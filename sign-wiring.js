// How a contained house is wired to sign through the host (greenhouse decisions/0611, (b)). One place for the three
// facts that main.js and the measurement must agree on: where the host signer's socket is mounted, the env that tells
// the house to sign through it, and how the container is left with PUBLIC keys only. There is NO keyring mount and NO
// pcscd mount here — that is the whole point: the private key never enters the container.
'use strict'

const path = require('node:path')
const { execFileSync } = require('node:child_process')

const SOCKET_BASENAME = 'sign.sock'
const ENDPOINT_BASENAME = 'sign-endpoint.json'
const CONTAINER_SOCKET_DIR = '/run/milpa'
const CONTAINER_SOCKET = CONTAINER_SOCKET_DIR + '/' + SOCKET_BASENAME
const CONTAINER_ENDPOINT = CONTAINER_SOCKET_DIR + '/' + ENDPOINT_BASENAME

// Linux containers share the host kernel, so a bind-mounted Unix socket works with zero network ports.
// Non-Linux hosts (macOS / Windows Docker Desktop) run containers inside a VM where Unix sockets return
// EOPNOTSUPP across VirtioFS (greenhouse evidence/1278); they use loopback TCP with a 256-bit session token
// written to `sign-endpoint.json` inside the mounted directory (greenhouse decisions/0646).
function signTransport (platform = process.platform) {
  return platform === 'linux' ? 'unix' : 'tcp'
}

// The host path the signer binds (kept short so the unix socket path stays under the ~107-byte limit).
function hostSocketPath (socketDir) { return path.join(socketDir, SOCKET_BASENAME) }

// The host path where the TCP loopback signer writes its 0600 JSON endpoint descriptor on non-Linux hosts.
function hostEndpointPath (socketDir) { return path.join(socketDir, ENDPOINT_BASENAME) }

// The `docker run` additions for 0611 / 0646: mount the signer DIR in (the socket or endpoint descriptor appears
// inside it once the host binds), and set MILPA_SIGN_SOCKET so the house's RemoteOperationSigner asks the host
// instead of signing locally. The dir is mounted (not the file) so the target need not pre-exist and survives
// MILPA_KEEP_BACKEND=1 restarts with rotated ephemeral ports/tokens.
function containerSignArgs (socketDir, platform = process.platform) {
  const target = signTransport(platform) === 'tcp' ? CONTAINER_ENDPOINT : CONTAINER_SOCKET
  return ['-v', `${socketDir}:${CONTAINER_SOCKET_DIR}`, '-e', `MILPA_SIGN_SOCKET=${target}`]
}

// After the house is up, give the container ONLY the public key(s) it needs to VERIFY — exported from the host keyring,
// imported into the container's own (unmounted) keyring. The private key stays on the host. Returns how many SECRET
// keys remain in the container (must be 0) and whether a public key was provisioned. Uses execFileSync throughout:
// gpg import reads the armored key on stdin, which async execFile cannot feed.
function provisionPublicKeyring ({ container, hostGnupg, gpg = 'gpg' }) {
  let pub = ''
  try {
    pub = execFileSync(gpg, ['--armor', '--export'], { env: { ...process.env, GNUPGHOME: hostGnupg }, encoding: 'utf8', maxBuffer: 1 << 24 })
  } catch { pub = '' }
  const hasPub = pub.includes('BEGIN PGP PUBLIC KEY')
  if (hasPub) {
    try { execFileSync('docker', ['exec', '-i', container, 'gpg', '--batch', '--import'], { input: pub, stdio: ['pipe', 'ignore', 'ignore'] }) } catch {}
  }
  // -1 means the check could not run — NOT "0 secrets". An empty result is not a fact (0611 review).
  let secret = -1
  try {
    const out = execFileSync('docker', ['exec', container, 'gpg', '--list-secret-keys', '--with-colons'], { encoding: 'utf8' })
    secret = (out || '').split('\n').filter((l) => l.startsWith('sec')).length
  } catch { secret = -1 }
  return { secret, provisioned: hasPub }
}

module.exports = {
  containerSignArgs,
  hostSocketPath,
  hostEndpointPath,
  signTransport,
  provisionPublicKeyring,
  CONTAINER_SOCKET,
  CONTAINER_ENDPOINT,
  CONTAINER_SOCKET_DIR
}
