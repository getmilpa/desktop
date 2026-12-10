// THE HOST SIGNER (greenhouse decisions/0611, decided by Rod 2026-10-10, option b).
//
// A contained house holds no private signing key (GHSA-fjwx-8j4j-cqfq). When it needs a `--sign` signature its
// RemoteOperationSigner (milpa/app-runtime) asks HERE, over a unix socket the Desktop bound into the container. This
// module — run in the Electron MAIN, where the person is — builds the canonical the house will verify, SHOWS the
// person exactly that, signs only on their approval with a key that never leaves the host, and answers. The approval
// is injected (`approve`), so the main shows it in a window out of the house page's reach; a test injects its own.
//
// The socket contract (v1) is milpa/app-runtime's RemoteOperationSigner docblock:
//   request  {"version":1,"operation":<string>,"arguments":<object>,"host":<string>}   (no timestamp: the HOST stamps it)
//   response {"version":1,"ok":true,"payload":<canonical string>,"signature":<armored>}  or  {"version":1,"ok":false,"why":<string>}

'use strict'

const net = require('node:net')
const os = require('node:os')
const fs = require('node:fs')
const path = require('node:path')
const crypto = require('node:crypto')
const { execFile } = require('node:child_process')

const PROTOCOL_VERSION = 1

// One request per connection, bounded. A hostile house could otherwise send more bytes after the first line (while a
// person is still deciding) to raise a SECOND approval window for one connection — consent fatigue — or never send a
// newline at all and grow the buffer without bound (0611 review).
const MAX_REQUEST_BYTES = 64 * 1024

// The bytes the house verifies and re-canonicalizes (milpa/tool-runtime OperationAuthorization::canonical): every map
// sorted at every depth, the top level alphabetical, unescaped unicode and slashes — which JSON.stringify already is.
// The house re-sorts and re-encodes both sides, so this need not be byte-identical with PHP; keeping it the same shape
// keeps the bytes the person approves legible and close to what the house rebuilds.
function canonical (operation, args, host, issuedAt, nonce) {
  const sortDeep = (v) => {
    if (Array.isArray(v)) return v.map(sortDeep)
    if (v && typeof v === 'object') {
      const o = {}
      for (const k of Object.keys(v).sort()) o[k] = sortDeep(v[k])
      return o
    }
    return v
  }
  return JSON.stringify({ arguments: sortDeep(args || {}), host, issuedAt, nonce, operation })
}

// gpg detaches a signature over the canonical, from the GNUPGHOME given (the person's key, on the host). No --batch:
// a card touch or passphrase must be able to reach the person.
function detachSign (payload, gnupgHome, gpgBinary = 'gpg') {
  return new Promise((resolve) => {
    const file = path.join(os.tmpdir(), 'milpa-host-authz-' + crypto.randomBytes(8).toString('hex'))
    try { fs.writeFileSync(file, payload) } catch { return resolve(null) }
    execFile(gpgBinary, ['--armor', '--detach-sign', '--output', '-', file], { env: { ...process.env, GNUPGHOME: gnupgHome }, maxBuffer: 1 << 20 }, (err, stdout) => {
      try { fs.unlinkSync(file) } catch {}
      resolve(!err && typeof stdout === 'string' && stdout.includes('BEGIN PGP SIGNATURE') ? stdout : null)
    })
  })
}

// Start the host signer on a Unix socket (Linux default) or loopback TCP with a 256-bit per-launch session token
// (macOS / Docker Desktop VM, where host Unix sockets return EOPNOTSUPP across VirtioFS — greenhouse decisions/0646).
// `approve(authorization)` resolves true to sign, false/throw to refuse — the authorization it is given (operation,
// arguments, host, issuedAt, nonce, and `canonical`: the exact bytes to be signed) is EXACTLY what gets signed, so
// what the person sees is what they sign. `gnupgHome` holds the person's private key. Returns the net.Server.
function tokenMatches (provided, expected) {
  if (typeof provided !== 'string' || typeof expected !== 'string') return false
  const a = Buffer.from(provided, 'utf8')
  const b = Buffer.from(expected, 'utf8')
  return a.length === b.length && a.length > 0 && crypto.timingSafeEqual(a, b)
}

function writeEndpointAtomically (endpointPath, descriptor) {
  const dir = path.dirname(endpointPath)
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 })
  const tmp = `${endpointPath}.tmp-${process.pid}-${crypto.randomBytes(4).toString('hex')}`
  fs.writeFileSync(tmp, JSON.stringify(descriptor) + '\n', { mode: 0o600 })
  try { fs.chmodSync(tmp, 0o600) } catch {}
  fs.renameSync(tmp, endpointPath)
}

function serve ({
  socketPath,
  endpointPath,
  transport = 'unix',
  host = '127.0.0.1',
  publicHost = 'host.docker.internal',
  port = 0,
  token,
  gnupgHome,
  approve,
  gpgBinary = 'gpg'
}) {
  if (transport !== 'unix' && transport !== 'tcp') {
    throw new Error(`Unsupported host-signer transport: ${transport}`)
  }
  const isTcp = transport === 'tcp'
  if (isTcp && host !== '127.0.0.1' && host !== '::1') {
    throw new Error(`Refusing non-loopback host-signer bind: ${host}`)
  }
  const sessionToken = isTcp
    ? (typeof token === 'string' && /^[a-f0-9]{64}$/i.test(token) ? token : crypto.randomBytes(32).toString('hex'))
    : null

  if (!isTcp) {
    try { fs.unlinkSync(socketPath) } catch {}
  }

  const server = net.createServer((conn) => {
    let buf = ''
    let done = false
    let started = false // one request per connection: once the first line is in, later data cannot raise a 2nd window
    const reply = (obj) => { if (done) return; done = true; try { conn.write(JSON.stringify(obj) + '\n') } catch {} try { conn.end() } catch {} }
    conn.setEncoding('utf8')
    conn.on('data', async (chunk) => {
      if (started || done) return // ignore anything after the first line — no duplicate approval for one connection
      buf += chunk
      if (buf.length > MAX_REQUEST_BYTES) return reply({ version: PROTOCOL_VERSION, ok: false, why: 'the request was too large' })
      const nl = buf.indexOf('\n')
      if (nl < 0) return
      started = true
      let req
      try { req = JSON.parse(buf.slice(0, nl)) } catch { return reply({ version: PROTOCOL_VERSION, ok: false, why: 'the request could not be read' }) }
      if (req.version !== PROTOCOL_VERSION) return reply({ version: PROTOCOL_VERSION, ok: false, why: 'unsupported protocol version' })

      // TCP loopback transport requires the 256-bit per-launch session token BEFORE opening any approval window (0646).
      if (isTcp && !tokenMatches(req.token, sessionToken)) {
        return reply({ version: PROTOCOL_VERSION, ok: false, why: 'unauthorized signer request' })
      }

      // The HOST stamps issuedAt (its own clock) and the nonce — never the house's `now` (0611).
      const authorization = {
        operation: String(req.operation),
        arguments: (req.arguments && typeof req.arguments === 'object') ? req.arguments : {},
        host: String(req.host),
        issuedAt: new Date().toISOString(),
        nonce: crypto.randomBytes(16).toString('hex')
      }

      // The person approves the EXACT bytes that get signed: build the canonical once, show THAT, sign THAT. What the
      // approval window renders is `payload` itself — never a description the house sent alongside (0611, point 1).
      const payload = canonical(authorization.operation, authorization.arguments, authorization.host, authorization.issuedAt, authorization.nonce)
      let approved = false
      try { approved = (await approve({ ...authorization, canonical: payload })) === true } catch { approved = false }
      if (!approved) return reply({ version: PROTOCOL_VERSION, ok: false, why: 'the person did not approve it' })

      const signature = await detachSign(payload, gnupgHome, gpgBinary)
      if (signature === null) return reply({ version: PROTOCOL_VERSION, ok: false, why: 'the key on this host did not sign' })
      reply({ version: PROTOCOL_VERSION, ok: true, payload, signature })
    })
    conn.on('error', () => reply({ version: PROTOCOL_VERSION, ok: false, why: 'the connection failed' }))
  })

  if (isTcp) {
    server.milpaSignerToken = sessionToken
    server.on('listening', () => {
      if (!endpointPath) return
      const addr = server.address()
      if (addr && typeof addr === 'object' && Number.isInteger(addr.port)) {
        try {
          writeEndpointAtomically(endpointPath, {
            version: PROTOCOL_VERSION,
            transport: 'tcp',
            host: publicHost,
            port: addr.port,
            token: sessionToken
          })
        } catch {}
      }
    })
    server.on('close', () => {
      if (endpointPath) { try { fs.unlinkSync(endpointPath) } catch {} }
    })
    server.listen(port, host)
  } else {
    server.listen(socketPath)
  }

  return server
}

module.exports = { serve, canonical, detachSign, PROTOCOL_VERSION }
