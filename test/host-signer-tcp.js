// Falsifiers for the macOS / non-Linux TCP loopback host-signer transport (greenhouse decisions/0646, evidence/1278).
// Apache-2.0 · (c) Rodrigo Vicente - TeamX Agency
'use strict'

const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const net = require('node:net')
const os = require('node:os')
const path = require('node:path')
const { execFileSync } = require('node:child_process')

const hostSigner = require('../host-signer.js')
const signWiring = require('../sign-wiring.js')

function askTcp (port, payload) {
  return new Promise((resolve, reject) => {
    const conn = net.createConnection({ host: '127.0.0.1', port }, () => {
      conn.write(JSON.stringify(payload) + '\n')
    })
    conn.setEncoding('utf8')
    let buf = ''
    conn.on('data', (chunk) => { buf += chunk })
    conn.on('end', () => {
      try { resolve(JSON.parse(buf.trim())) } catch (e) { reject(new Error(`bad json: ${buf}`)) }
    })
    conn.on('error', reject)
  })
}

test('signWiring picks unix on linux and tcp endpoint descriptor on darwin/non-linux', () => {
  assert.equal(signWiring.signTransport('linux'), 'unix')
  assert.equal(signWiring.signTransport('darwin'), 'tcp')
  assert.equal(signWiring.signTransport('win32'), 'tcp')

  assert.deepEqual(
    signWiring.containerSignArgs('/tmp/s', 'linux'),
    ['-v', '/tmp/s:/run/milpa', '-e', 'MILPA_SIGN_SOCKET=/run/milpa/sign.sock']
  )
  assert.deepEqual(
    signWiring.containerSignArgs('/tmp/s', 'darwin'),
    ['-v', '/tmp/s:/run/milpa', '-e', 'MILPA_SIGN_SOCKET=/run/milpa/sign-endpoint.json']
  )
})

test('host-signer refuses non-loopback TCP bind and unknown transports', () => {
  assert.throws(
    () => hostSigner.serve({ transport: 'tcp', host: '0.0.0.0', gnupgHome: '/tmp', approve: async () => false }),
    /Refusing non-loopback/
  )
  assert.throws(
    () => hostSigner.serve({ transport: 'http', gnupgHome: '/tmp', approve: async () => false }),
    /Unsupported host-signer transport/
  )
})

test('TCP host-signer writes 0600 descriptor, blocks bad tokens before approve(), signs valid token, and rotates on restart', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'milpa-tcp-signer-'))
  const gnupg = path.join(dir, 'gpg')
  const signDir = path.join(dir, 'sign')
  fs.mkdirSync(gnupg, { recursive: true, mode: 0o700 })
  fs.writeFileSync(path.join(gnupg, 'gpg-agent.conf'), 'disable-scdaemon\n')
  const params = '%no-protection\nKey-Type: eddsa\nKey-Curve: ed25519\nKey-Usage: sign\nName-Real: Lab TCP\nName-Email: tcp@lab.local\nExpire-Date: 0\n%commit\n'
  execFileSync('gpg', ['--batch', '--pinentry-mode', 'loopback', '--gen-key'], {
    input: params,
    env: { ...process.env, GNUPGHOME: gnupg },
    stdio: ['pipe', 'ignore', 'ignore']
  })

  const endpointPath = signWiring.hostEndpointPath(signDir)
  let approveCalls = 0
  const srv = hostSigner.serve({
    transport: 'tcp',
    endpointPath,
    gnupgHome: gnupg,
    approve: async () => { approveCalls++; return true }
  })
  await new Promise((resolve) => srv.once('listening', resolve))

  try {
    assert.ok(fs.existsSync(endpointPath), 'endpoint descriptor must be written on listening')
    const stat = fs.statSync(endpointPath)
    assert.equal(stat.mode & 0o777, 0o600, 'endpoint descriptor must be 0600')
    const desc = JSON.parse(fs.readFileSync(endpointPath, 'utf8'))
    assert.equal(desc.version, 1)
    assert.equal(desc.transport, 'tcp')
    assert.equal(desc.host, 'host.docker.internal')
    assert.ok(Number.isInteger(desc.port) && desc.port > 0)
    assert.match(desc.token, /^[a-f0-9]{64}$/)

    // Negative control 1: missing token -> rejected BEFORE approve() is ever called.
    const noTok = await askTcp(desc.port, { version: 1, operation: 'capabilities:enable', arguments: {}, host: 'mac' })
    assert.equal(noTok.ok, false)
    assert.equal(noTok.why, 'unauthorized signer request')
    assert.equal(approveCalls, 0)

    // Negative control 2: wrong 64-hex token -> rejected BEFORE approve() is ever called.
    const badTok = await askTcp(desc.port, { version: 1, operation: 'capabilities:enable', arguments: {}, host: 'mac', token: '0'.repeat(64) })
    assert.equal(badTok.ok, false)
    assert.equal(badTok.why, 'unauthorized signer request')
    assert.equal(approveCalls, 0)

    // Positive control: valid token -> reaches approve() and signs with the host lab GPG key.
    const ok = await askTcp(desc.port, { version: 1, operation: 'capabilities:enable', arguments: { capability: 'milpa/admin' }, host: 'mac', token: desc.token })
    assert.equal(ok.ok, true)
    assert.equal(approveCalls, 1)
    assert.ok(ok.signature.includes('BEGIN PGP SIGNATURE'))
    assert.ok(ok.payload.includes('"capabilities:enable"'))

    // Closing unlinks endpointPath.
    await new Promise((resolve) => srv.close(resolve))
    assert.equal(fs.existsSync(endpointPath), false, 'endpoint descriptor must be unlinked on close')

    // Simulated MILPA_KEEP_BACKEND=1 restart rotates port and session token atomically.
    const srv2 = hostSigner.serve({
      transport: 'tcp',
      endpointPath,
      gnupgHome: gnupg,
      approve: async () => true
    })
    await new Promise((resolve) => srv2.once('listening', resolve))
    try {
      const desc2 = JSON.parse(fs.readFileSync(endpointPath, 'utf8'))
      assert.notEqual(desc2.token, desc.token, 'restart must rotate the 256-bit session token')
      const stale = await askTcp(desc2.port, { version: 1, operation: 'capabilities:enable', arguments: {}, host: 'mac', token: desc.token })
      assert.equal(stale.ok, false, 'previous launch token must be refused after restart')
      const fresh = await askTcp(desc2.port, { version: 1, operation: 'capabilities:enable', arguments: {}, host: 'mac', token: desc2.token })
      assert.equal(fresh.ok, true, 'fresh rotated token must sign')
    } finally {
      await new Promise((resolve) => srv2.close(resolve))
    }
  } finally {
    try { srv.close() } catch {}
    fs.rmSync(dir, { recursive: true, force: true })
  }
})
