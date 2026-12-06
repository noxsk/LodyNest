<p align="center">
    <a href="https://github.com/noxsk/LodyNest/releases">
        <img src="https://img.shields.io/badge/Releases-Download-24292F?logo=github&logoColor=white"/>
    </a>
    <a href="https://github.com/noxsk/LodyNest/releases">
        <img src="https://img.shields.io/badge/macOS-000000?logo=apple&logoColor=F0F0F0"/>
    </a>
    <a href="https://github.com/noxsk/LodyNest/releases">
        <img src="https://custom-icon-badges.demolab.com/badge/Windows-0078D6?logo=windows11&logoColor=white"/>
    </a>
    <a href="https://github.com/noxsk/LodyNest/releases">
        <img src="https://img.shields.io/badge/Linux-FCC624?logo=linux&logoColor=black"/>
    </a>
    <a href="https://github.com/noxsk/LodyNest/pkgs/container/lodynest">
        <img src="https://img.shields.io/badge/Docker-GHCR-2496ED?logo=docker&logoColor=white"/>
    </a>
</p>

<p align="center">
  <a href="https://github.com/noxsk/LodyNest">
    <picture>
      <img src="./lodynest/assets/icons/icon-mac.png" width="128"/>
    </picture>
  </a>
</p>
<h1 align="center">
  <a href="https://github.com/noxsk/LodyNest">LodyNest</a>
</h1>
<p align="center">
  <b>English</b> | <a href="./README.zh-CN.md">简体中文</a>
</p>
<p align="center">
  <b>Self-hosted server and client builds for <a href="https://github.com/LodyAI/Lody">Lody</a>.</b>
</p>
<p align="center">
  <a href="https://github.com/noxsk/LodyNest/releases"><b>Downloads</b></a>
  |
  <a href="./lodynest/docs/cli-install.md"><b>CLI &amp; Mesh Guide</b></a>
  |
  <a href="./lodynest/README.md"><b>Self-Hosting Guide</b></a>
  |
  <a href="https://github.com/LodyAI/Lody"><b>Upstream (LodyAI/Lody)</b></a>
  |
  <a href="https://lody.ai/docs/"><b>Lody Docs</b></a>
</p>

<p align="center">
  <img src="./site-docs/public/_docs-assets/lody-readme-hero.png" alt="Lody workspace across desktop and connected machines" width="100%" />
</p>

[Lody](https://github.com/LodyAI/Lody) ([lody.ai](https://lody.ai)) is an open-source workspace for running and sharing coding agent conversations across machines. Its desktop app, CLI, and end-to-end encryption protocol are open-source, while the official sync backend is hosted and closed-source.

**LodyNest** builds on Lody to provide a self-hostable cloud backend and matching Web, Desktop, and CLI builds. All extra code lives inside [`lodynest/`](./lodynest/README.md) without touching upstream source files, making it straightforward to pull upstream updates. Many thanks to the Lody team and contributors for open-sourcing the client, ACP runtime, and E2EE stack.

## What LodyNest adds

### Self-hosted sync server on a single port

You can run the server on a plain VPS using just a public IP and any port (for example `https://203.0.113.10:8443`), without buying a domain or binding ports 80/443. The Web UI, Convex API, real-time Loro streams, and file attachments are all served behind one HTTPS port. Storage uses built-in SQLite and the local disk, so there is no external Postgres, Redis, or S3 to set up.

On first setup, LodyNest generates a private Root CA and server certificate. Browsers and phones can install the certificate from `/bootstrap` (`.crt` and Apple `.mobileconfig`), while the CLI and desktop app verify the server's Root CA public-key fingerprint via a `lodynest://` bootstrap URI instead of disabling TLS checks.

### Cloud sync and end-to-end encryption

LodyNest implements the cloud APIs expected by the upstream client: invite-gated email/password sign-in, workspace and session sync, chunked file and image uploads, prompt shortcuts, and session sharing.

It also implements the server side of Lody's end-to-end encryption: signed ledgers, key mailboxes, device and machine pairing, machine sharing, and the recovery vault (recovery file and passphrase). Encrypted streams validate frame signatures before writing and store only ciphertext on disk.

### Web UI, multi-server desktop app, and local mode

Alongside upstream's local desktop build, LodyNest ships a self-hosted Web app and a desktop wrapper that can switch between local-only mode and one or more self-hosted servers. Each server keeps its own isolated data directory, and you can switch servers directly from the `Lody → Server` menu or `Settings → About`.

### Mesh networking (Personal & Team modes)

LodyNest includes built-in Mesh networking on port `8787` to connect desktops, CLI machines, and Linux servers directly while keeping existing local workspaces in place.

- **Personal mode**: Pair your own devices with a one-time link (`lodynest://pair/v1`) or an 8-character LAN code, including remote Linux hosts (`--role headless-host`).
- **Team mode**: Run an always-on Team Center for member invites, workspace or single-session sharing (read-only or agent execution, with optional relay-only mode to keep host IPs private), and encrypted WebSocket relay. Existing personal networks can switch to Team mode without re-pairing devices. See the **[CLI & Mesh Guide](./lodynest/docs/cli-install.md#4-mesh-networking-port-8787)**.

### Headless SSH machines and Tailscale preview

On remote Linux boxes or GPU servers without a display, `lodynest` skips browser sign-in and supports terminal login (`lodynest cloud login`) or token pairing (`lodynest cloud pair`), plus one-command `systemd` / `launchd` service installation.

If your server and dev machines share a Tailscale network, LodyNest can proxy remote web previews over Tailscale instead of `cloudflared`, and refresh server certificate SANs when Tailscale IPs change without re-pairing clients.

### Prebuilt binaries and conflict-free upstream sync

Upstream `apps/` and `packages/` stay untouched; contract checks verify API and environment compatibility against upstream on every push. GitHub Actions builds ready-to-run desktop installers, single-file executables (Node SEA, no Node runtime required), portable server archives, and multi-arch Docker images.

## Installation & Quick Start

Prebuilt packages are available on **[GitHub Releases](https://github.com/noxsk/LodyNest/releases)**:

- **Desktop apps**: `.dmg` / `.zip` (macOS arm64 & x64), `.exe` (Windows x64), `.AppImage` / `.deb` (Linux x64 & arm64) — includes both the multi-server `LodyNest` build and the standard local `LodyOSS` build
- **Single-file CLI & server (`lodynest-standalone-*`)**: standalone binaries for Linux, macOS, and Windows with the Web UI bundled
- **Portable archive (`lodynest-server-cli-*`)**: Node bundle for running the server and CLI directly
- **Docker image (`linux/amd64`, `linux/arm64`)**: `docker pull ghcr.io/noxsk/lodynest:latest`

> On macOS, desktop builds are not notarized with an Apple developer certificate. If Gatekeeper blocks first launch, run `xattr -dr com.apple.quarantine /Applications/LodyNest.app`.

### Install the CLI on Debian / Ubuntu

```bash
# Install to ~/.local/bin/lodynest (no sudo or Node.js required)
curl -fsSL https://raw.githubusercontent.com/noxsk/LodyNest/main/lodynest/scripts/install.sh | bash

# Or install system-wide to /usr/local/bin/lodynest
curl -fsSL https://raw.githubusercontent.com/noxsk/LodyNest/main/lodynest/scripts/install.sh | sudo bash
```

For installer options, manual setup on Linux/macOS/Windows, `systemd` units, and `lodynest mesh` / `lodynest team` usage, see **[CLI & Mesh Guide](./lodynest/docs/cli-install.md)** ([简体中文](./lodynest/docs/cli-install.zh-CN.md)).

### 1. Start a self-hosted server

```bash
# Generate certificates, admin account, and initial invite code
lodynest server init --public-ip <YOUR_PUBLIC_IP> --port 8443

# Start the HTTPS gateway, streams, attachment storage, and Convex backend
lodynest server start
```

Open `https://<YOUR_PUBLIC_IP>:8443/bootstrap` to download the Root CA for browsers/mobile, or use the printed `lodynest://v1?...` URI in the CLI and desktop app.

### 2. Connect a machine (or run locally without a server)

```bash
# Connect to your server (verifies CA fingerprint during TLS handshake)
lodynest cloud connect "lodynest://v1?url=...&ca=..." --name home-vps

# Sign in from a terminal or pair a headless SSH machine
lodynest cloud login --email you@example.local --password-stdin
# or: lodynest cloud pair --token ln_pair_... --machine-name dev-box

# Register a background service (systemd or launchd)
lodynest cloud daemon template --platform systemd --install
```

If you don't need cloud sync, switch to local-only mode with `lodynest cloud mode local` (or pass `--local` per command).

For CLI setup and Mesh networking (`8787`), see **[CLI & Mesh Guide](./lodynest/docs/cli-install.md)**. For Tailscale preview routing, private DERP config, Docker Compose, and building from source, see **[`lodynest/README.md`](./lodynest/README.md)**.

## Repository

- [`lodynest/`](./lodynest/README.md) — Self-hosted server, private PKI, SQLite streams & blob storage, Convex backend, Tailscale proxy, Web & multi-server Desktop shells, and unified `lodynest` CLI
- `.github/workflows/lodynest-*.yml` — CI checks and multi-platform release builds
- `apps/cli` — Upstream CLI and daemon for connecting machines and running agents
- `apps/electron` — Upstream Lody desktop app
- [`apps/mobile`](apps/mobile/README.md) & [`apps/mobile-capacitor`](apps/mobile-capacitor/README.md) — Upstream mobile clients
- `packages/*` — Upstream UI, shared protocols, Loro Streams RPC, and E2EE libraries ([`packages/e2ee-core`](packages/e2ee-core/README.md))
- `site-docs` & [`skills`](skills/README.md) — Upstream documentation and Agent skills

Upstream development guidelines remain in [CONTRIBUTING.md](./CONTRIBUTING.md).

## Credits

- **[Lody (`LodyAI/Lody`)](https://github.com/LodyAI/Lody)** ([lody.ai](https://lody.ai)) — The upstream project this repository forks from, licensed under [Apache-2.0](./LICENSE). Thanks to the Lody team and all contributors for building and open-sourcing Lody.
- **[Loro](https://loro.dev/)** — CRDT and Durable Streams libraries powering Lody's state sync.
- **[Innei's `lody-ios`](https://github.com/Innei/lody-ios)** — Upstream foundation for the native mobile app in [`apps/mobile`](apps/mobile/README.md); see [mobile credits](apps/mobile/README.md#credits-and-origins) for preserved notices.
