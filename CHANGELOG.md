# Changelog

All notable changes to Milpa Desktop are documented here. This project adheres to
[Semantic Versioning](https://semver.org/) and [Keep a Changelog](https://keepachangelog.com/).

## [Unreleased]

## [0.6.4] - 2026-12-10

### Fixed
- Host signing (`decisions/0611`) now works across VirtioFS on Docker Desktop for macOS (and other non-Linux hosts): `host-signer.js` binds loopback-only `127.0.0.1:0` with a fresh 256-bit per-launch session token, atomically writes `/run/milpa/sign-endpoint.json` (`0600`) inside the mounted sign directory, unlinks it on `close()`, and verifies `req.token` with `crypto.timingSafeEqual` before invoking `approve()`. Linux remains unchanged on `unix:///run/milpa/sign.sock`. Paired with `milpa/app-runtime >= 0.227.0` (`RemoteOperationSigner` fail-closed descriptor validation, SSRF host allowlist, and `MILPA_KEEP_BACKEND=1` restart rotation) (greenhouse decisions/0646, evidence/1278, evidence/1279). (#29)

### Known limits
- Physical end-to-end validation covers Linux and Apple Silicon macOS with Docker Desktop (`arm64`/`aarch64`); physical Windows (`win32`) execution remains unmeasured.

## [0.6.3] - 2026-12-09

### Security
- Linux releases are gated on the packaged AppImage renderer sandbox (`--enable-sandbox`) with a release-time proof check linking the uploaded AppImage digest to the sandbox gate output (greenhouse evidence/1261). (#24)
- Local backend listeners are confined to loopback (`127.0.0.1`) with strict own-socket attribution, private PID namespace checks, and `no-new-privileges=true` on Linux container launches; incompatible retained backends are refused without silent recreation (greenhouse evidence/1262, evidence/1263). (#25)

### Fixed
- Upgraded Electron to `45.4.1` (Node `>=22.12.0`) to eliminate the modal parent teardown crash observed in `smoke-key`, and resolved Electron's lazy first-launch binary download cleanly in `run-desktop.sh` and `test/verify.sh` (greenhouse evidence/1263). (#26, #27)
- Bounded network inspection and localized identity-check failure messages. (#25)

### Known limits
- The macOS arm64 DMG and ZIP artifacts are built and verified in CI (`macos-latest`), and the published `ghcr.io/getmilpa/framework:dev-frankenphp` image passes multi-arch manifest and Linux container checks; physical Docker Desktop runtime execution on macOS remains unmeasured until run on a Mac host (greenhouse evidence/1263).

## [0.6.2] - 2026-11-21

### Fixed
- A retained backend reports its observed image reference and immutable image ID instead of the configured next-launch image. Failed inspection displays unknown; lookup or signer failures while retaining a backend no longer fall through to removing it. Fresh launches also report the created container's image. These startup observations do not assert installed Composer versions or track external container replacement.

## [0.6.1] - 2026-10-10

### Fixed
- The default model endpoint is a placeholder, not a lab machine's name (greenhouse evidence/1144). The agent defaulted to a lab machine's address — the house's own local model, not the person's. The default is now `http://model.example:11438`, a placeholder no model answers, so a fresh install points nowhere until the person sets `MILPA_AGENT_BASE_URL` (and `MILPA_AGENT_MODEL`) to their own model's address. A `.local` mDNS name may not resolve inside the container (common on macOS Docker): use the LAN IP there. (#19)

## [0.6.0] - 2026-10-10

### Security
- The house signs through the host, and holds no signing key (greenhouse decisions/0611; GHSA-fjwx-8j4j-cqfq). The container no longer mounts the person's signing keyring (`~/.milpa/gnupg`) or `/run/pcscd`: those let any code the house ran sign as the person. The Electron main is now the signer — it holds the key in a **new** keyring no container ever saw (`~/.milpa/host-gnupg`; the old mounted one is treated as compromised and the person re-enrolls), shows each operation in a window the house page cannot reach, and signs only on the person's approval. The container holds **public keys only** and verifies. The approval window deadline is shorter than the house's freshness window, with a countdown, so a slow approval refuses cleanly; a refusal, a timeout, or no host each come back to the house with their reason, logged. Measured under xvfb with lab keys. (#17)

### Added
- The boot screen guides enabling the **workspace** (`capabilities:enable milpa/agent-workspace --sign`). The one-time link that enabling the panel (`milpa/admin`) prints does not carry `agent:run`, so a person who enrolls with it cannot drive the agent (the panel's composer refuses with `MILPA_SCOPE_DENIED`); the link that enabling the workspace prints does. The boot screen now also guides the workspace and says its link is the one to paste. The Desktop only guides the signed command — it does not widen any grant's scope (greenhouse decisions/0614 F5; t-0092). (#18)

### Fixed
- Pack the host-signer modules `main.js` loads — `host-signer.js`, `sign-wiring.js`, `host-approve.js`, and the approval window's preload `sign-approval-preload.js` — into `build.files`. #17 added the `require`s but not the build entries, so the packaged app would have failed to load. Caught by `test/open-where.js`.

## [0.5.3] - 2026-10-04

### Added
- The window asks for a security key's PIN (Linux; greenhouse decisions/0568). The house requires user verification, a key without a fingerprint reader gives it by PIN, and the PIN is asked by the client — which Electron's Chromium is not, through Electron 44. So the Desktop is that client: on a page of the house, `navigator.credentials.create` and `.get` ask the main process first; when a plugged-in key needs its PIN asked, the Desktop speaks CTAP2 to it over `hidraw` (`security-key/`, no native module) and asks for the PIN in a window of its own (`renderer/key.html`), which shows who is asking and how many attempts the key has left. A PIN the key refuses is never sent again by itself; one that cannot be a PIN is never sent at all. With several keys plugged in the person touches the one they mean, and at sign-in the key the house knows is found without a touch. Every other ceremony — a fingerprint key, a platform authenticator, verification not required — goes to Chromium untouched. The page is handed what a browser hands it and nothing else: not the bridge, not the PIN. New `milpa:webauthn` IPC, served only to the top frame of a page of this house. `MILPA_SECURITY_KEYS` names the keys to use (and no other device is opened). On macOS nothing changes yet: the browser stays the first offer there.

### Changed
- The boot screen offers «Open here» first where the Desktop can ask for a key's PIN (Linux) and says so; elsewhere the browser stays first, as before.

## [0.5.2] - 2026-10-04

### Fixed
- A security key that asks for a PIN can register and sign in: the boot screen opens the one-time link and the panel **in your browser** (first button), or in the window (second). Electron ships Chromium's WebAuthn without a PIN dialog, so in the window a ceremony that requires user verification — every one of the house's — answered «The key did not answer: The operation either timed out or was not allowed» to a YubiKey 5 (greenhouse decisions/0566, evidence/1100). Where the panel was last opened is remembered; a launch opens it in the window by itself only after a sign-in finished there. The right-click menu on a page of the house offers «Open in your browser». New `milpa:openInBrowser` IPC, held to links of this house like `milpa:openInWindow`.
- The boot screen no longer prints `foundation:found --domain="…" --objective="…" --sign`, a command that founded a house with «…» when copied as it stood. It asks what the house is for and what founding it should achieve, and composes the command — quoted for a shell — only when both fields say something.

## [0.5.1] - 2026-10-03

### Added
- The window reloads: Ctrl/Cmd+R, F5, Ctrl+Shift+R, Alt+←/→, and a right-click menu with Back / Forward / Reload. The Desktop's bridge stays out of the panel (greenhouse decisions/0563).

## [0.5.0] - 2026-10-03

### Fixed
- Passkeys on houses with milpa/auth ≥ 0.11 (app-runtime ≥ 0.201): the house only admits ceremonies from the origins it knows, and the Desktop's port (8899, or `MILPA_PORT`) was none of them — `http://localhost:8000` is what a house declares or derives — so the passkey window's registration and sign-in answered 401 (greenhouse evidence/1068). The container now starts with `MILPA_PASSKEY_ORIGINS=http://localhost:<port>`, the origin the passkey window opens at; the house adds it to its own from the app-runtime release that carries getmilpa/app-runtime#663 (greenhouse decisions/0534); older runtimes ignore the variable, so on them the window is still refused.

### Added
- The hub instead of the poll (greenhouse decisions/0508): by default the shell runs `ghcr.io/getmilpa/framework:dev-frankenphp` — the same app served by FrankenPHP classic, with its Mercure hub on the app's own port — keeping the image's own entrypoint, and subscribes to the driven session's topic (`milpa/sessions/<id>`). The model's reasoning streams into the bubble while it is being written; every other update rings one read of the session stream, which stays the truth. The subscriber JWT is signed inside the container for that one topic, so the key never leaves it. New `milpa:subscribe` / `milpa:unsubscribe` IPC and `window.milpa.subscribe` / `onHub`. `milpa:status` reports `image`, `server` and `hub`.
- Fallback floor: when the variant cannot be had, the plain `ghcr.io/getmilpa/framework:dev` runs under `php -S` with `PHP_CLI_SERVER_WORKERS=8`, and the renderer polls as before; if the hub drops mid-turn, main retries three times and the renderer falls back to polling. Which server runs is read from the image (its entrypoint), not from its tag; the hub is probed by what it answers, not assumed.

### Changed
- `run-desktop.sh` no longer pins `MILPA_IMAGE` to `:dev`: unset, it pre-pulls the FrankenPHP variant and falls back to `:dev`, the same order main.js follows.
- Passkey ceremony wiring (greenhouse decisions/0187, D-01): the decision gate now offers **Approve with passkey** and **Register passkey**. Because WebAuthn refuses the `file://` renderer (and an IP is not a valid relying-party id), these open a dedicated `http://localhost` window served by the container (`/webauthn/intent` showing the exact operation, `/webauthn/enroll`), so `navigator.credentials.*` runs at a real origin with rpId `localhost`. New `milpa:passkey` IPC handler + `window.milpa.passkey.{enroll,approve}` bridge. Requires the container app to serve the passkey pages (`milpa/app-runtime ≥ 0.111` + `passkey.rpId` in config). The resume that clears the agent's gate from the ceremony is the remaining backend step.

## [0.2.1]

### Fixed
- Components pane: the `Screen` / `Preview` labels no longer render as raw i18n keys (missing catalog entries, en + es).
- Decisions pane: the session-decisions list showed `[object Object]`; it now renders each decision's question with its answer as a badge, reading the real backend fields (`question`, `answer`, `expired`).


### Added
- Live preview pane: type the name of a screen the agent declared (`screen:declare`) and see it rendered.
- Cross-platform launcher (`run-desktop.sh`) that pulls the public image and seeds demo screens.
- Checksummed build (`build-desktop.sh`) and a CI workflow that builds Linux + macOS distributables with
  `SHA256SUMS.txt` on a `desktop-v*` tag.
- i18n (English default, Spanish selectable).

_Extracted into its own public home as a client of the framework._
