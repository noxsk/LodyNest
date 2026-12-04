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
      <img src="./site-docs/public/icon-mac.png" width="128"/>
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
  <b>Self-hosted cloud hub and multi-mode client distribution built on <a href="https://github.com/LodyAI/Lody">Lody</a>.</b>
</p>
<p align="center">
  Run a complete private Lody cloud on any VPS (even with only a public IP and custom port), with zero-knowledge E2EE sync, Tailscale hybrid mesh, headless SSH & serverless local support, and zero-modification upstream compatibility.
</p>
<p align="center">
  <a href="https://github.com/noxsk/LodyNest/releases">
    <b>Downloads</b>
  </a>
  |
  <a href="./lodynest/README.md">
    <b>Self-Hosted Guide</b>
  </a>
  |
  <a href="https://github.com/LodyAI/Lody">
    <b>Upstream Project (LodyAI/Lody)</b>
  </a>
  |
  <a href="https://lody.ai/docs/">
    <b>Upstream Docs</b>
  </a>
</p>

> **Upstream Project & Acknowledgements**
>
> LodyNest is built directly on top of **[LodyAI/Lody](https://github.com/LodyAI/Lody)** ([lody.ai](https://lody.ai)). Sincere thanks to the Lody team and all upstream contributors for creating and open-sourcing Lody — all core workspace UI, ACP agent runtime, multi-session orchestration, Code Collab diffs, Loro CRDT sync, and post-quantum E2EE foundations come from upstream Lody.

<p align="center">
  <img src="./site-docs/public/_docs-assets/lody-readme-hero.png" alt="LodyNest running Lody coding Agents across self-hosted desktop, web, and connected machines" width="100%" />
</p>

## What LodyNest Adds on Top of Lody

Upstream [Lody](https://github.com/LodyAI/Lody) provides an extraordinary local-first workspace for coding agents, while its hosted cloud backend is closed-source. **LodyNest** keeps all upstream Lody source code unmodified and adds a complete, open, self-hostable cloud hub and multi-mode client stack inside [`lodynest/`](./lodynest/README.md):

| Capability | Upstream Lody (OSS) | LodyNest Additions |
| :--- | :--- | :--- |
| **Cloud Backend** | Local-only OSS desktop/CLI; official cloud backend is closed | Complete self-hosted hub: single-origin HTTPS gateway, Convex backend (**176/176 `CloudApi`**), WAL SQLite Durable Streams, local disk Blob/Attachment edge |
| **Public Entry & TLS** | Assumes official hosted domains | **Zero-domain / arbitrary port** (`https://<public-ip>:8443`) with pure-Node Private Root CA, multi-SAN Leaf certs, SPKI SHA-256 pinning & `/bootstrap` trust portal |
| **E2EE Cloud Sync** | Client & protocol open-sourced; cloud storage closed | Full **12/12 E2EE namespaces**, Ed25519 short-lived JWTs, **LSCE v2 + Content v0** frame admission & `/record-boundary` enforcement, zero plaintext on disk |
| **Remote Preview** | Relies on `cloudflared` tunnel | **Tailscale Hybrid Mesh** (`@lodynest/tailscale-bridge`): SSRF-guarded `/preview-proxy`, live SAN cert sync without client re-pairing, optional `--verify-clients` private DERP |
| **Desktop & Web Clients** | Local-only desktop; no self-hosted Web SPA | **Native-fused Web SPA & Multi-Server Electron Desktop**: launch straight into Local or Cloud mode, per-server isolated `userData`, pinned-CA verifier, native `Lody → Server` menu & `Settings → About → Server` |
| **CLI & Headless / SSH** | Browser-centric cloud login | **Serverless Local mode** (`--local`), auto-detected **Headless/SSH terminal auth & pairing**, multi-server profiles, `--install` `systemd`/`launchd` daemons |
| **Upstream Sync & CI** | Release workflows bound to `LodyAI/Lody` signing secrets | **Zero upstream code edits**, automated 4-way contract drift guards, and standalone GitHub Actions producing runnable installers, zero-Node SEA binaries, and multi-arch Docker images |

### 1. Zero-Domain, Single-Origin Self-Hosted Cloud Hub

- **Public IP & Arbitrary Port**: Deploy on any VPS at `https://<public-ip>:8443` — no domain name, DNS setup, or port 80/443 required.
- **Single-Origin Reverse Proxy (`@lodynest/server`)**: Unifies Convex RPC/WebSocket, Better Auth & HTTP Actions, Loro Durable Streams, Blob/Attachment storage, Tailscale preview proxy, `/bootstrap`, `/runtime-env.js`, and the Web SPA on one HTTPS port.
- **SQLite-First, Zero External Databases**: Uses embedded WAL `node:sqlite` Durable Streams (`@lodynest/streams-gateway`), local disk Blob/Attachment storage (`@lodynest/blob-edge`, supporting avatars, images, 16 MiB multipart uploads, and E2EE encrypted chunks), and managed `convex-local-backend` — no external Postgres, Redis, S3, or mandatory Docker.

### 2. Zero-MITM Private PKI & Out-of-Band Trust Bootstrap

- **Pure-Node X.509 v3 PKI (`@lodynest/pki`)**: Generates a 10-year ECDSA P-256 Private Root CA and multi-SAN Leaf certificates (IPv4, IPv6, Tailscale IP, MagicDNS, optional domain) using only built-in `node:crypto`.
- **SPKI SHA-256 Fingerprint Pinning**: Clients connect via out-of-band `lodynest://v1?url=...&ca=...` Bootstrap URIs verified in constant time during the live TLS handshake — no browser flow needed and no insecure TLS bypass in production.
- **One-Click Browser & Mobile Trust (`/bootstrap`)**: Serves `.crt` and Apple `.mobileconfig` trust profiles directly from the hub for desktop and mobile browsers.

### 3. 100% Upstream CloudApi & Zero-Knowledge E2EE Parity

- **Full CloudApi Coverage (`lodynest/packages/convex-backend`)**: Implements all **30/30 namespaces (176/176 functions)** of upstream `@lody/cloud-api`, including invite-code-gated email/password Better Auth, all P0 core APIs, and P1 collaboration APIs (usage, prompt shortcuts, session sharing).
- **Complete 12-Namespace E2EE Backend**: Supports signed ledgers, key mailboxes, epoch staging, join/account/auto/member/machine pairing, atomic CAS machine sharing, recovery vault (recovery file + Argon2id passphrase, without hardcoding `lody.ai` Passkeys), and security audit events.
- **Cryptographic Frame Admission**: Issues RFC 8037 Ed25519 short-lived JWTs and enforces zero-dependency **LSCE v2 + Content v0** Ed25519 signature admission and `/record-boundary` snapshot validation in `@lodynest/streams-gateway`, rejecting plaintext or tampered frames with zero plaintext residue on disk.

### 4. Tailscale Hybrid Mesh & SSRF-Guarded Remote Preview

- **Authenticated Preview Proxy (`@lodynest/tailscale-bridge`)**: Replaces `cloudflared` with `/preview-proxy/:machineId/:token/*` (HTTP + WebSocket), strictly restricted to Tailscale CGNAT (`100.64.0.0/10`), ULA (`fd7a:115c:a1e0::/48`), and `*.ts.net` targets to eliminate SSRF risks.
- **Zero-Repairing Dynamic Cert Sync**: `lodynest server tailscale sync-certs` updates Leaf certificate SANs when Tailscale IP or MagicDNS changes while preserving the pinned Root CA SPKI fingerprint.
- **Private DERP Helper**: `lodynest server derp config` outputs Tailscale ACL `derpMap` snippets and strictly enforces `--verify-clients` on self-hosted `derper` instances.

### 5. Native UI Fusion & Multi-Server / Serverless Desktop & Web Clients

- **Zero-Edit Web SPA (`@lodynest/web`)**: Reuses upstream `packages/components` directly via `/runtime-env.js` and `@lodynest/runtime-env-shim` (no hardcoded build-time backend URLs), seamlessly integrating native `@lody/ui` StyleX `LoginPage` (`LoginDitherVisual` + `WindowDragStrip`) and an in-place `Server` management section inside `Settings → About`.
- **Multi-Server Electron Desktop (`@lodynest/desktop`)**: Launches straight into **Serverless Local mode** or the active Cloud hub with zero blocking splash wall, isolates `userData` per server/mode, verifies self-hosted hubs via host-scoped pinned-CA `setCertificateVerifyProc`, and provides native OS `Lody → Server` menu switching alongside `Settings → About → Server`.

### 6. Headless SSH, Serverless Local Mode & Unified CLI

- **Serverless Local Mode**: Use Lody without running any cloud server (`lodynest cloud mode local` / `lodynest --local ...`) with isolated local data storage.
- **Headless / SSH Native**: Automatically detects no-display, SSH, and CI sessions (`BROWSER=none`, `LODY_NO_BROWSER=1`), providing pure-terminal `lodynest cloud login --email ... --password-stdin` and one-command remote machine pairing (`lodynest cloud pair --token ...`).
- **Multi-Server Profiles & Autostart Daemons**: Manage multiple hubs with isolated `LODY_DATA_DIR` and `NODE_EXTRA_CA_CERTS`, and install `systemd` / `launchd` user services via `--install` (supporting both Node and standalone SEA binaries).

### 7. Zero-Modification Upstream Sync & Automated Multi-Platform Releases

- **Conflict-Free Upstream Sync**: All LodyNest code stays isolated inside `lodynest/` and `.github/workflows/lodynest-*.yml`; upstream `apps/` and `packages/` are never edited.
- **Automated Contract Drift Guards**: `npm run check:upstream-contracts` verifies all 21 `VITE_*` env vars, 12 HTTP contracts, upstream patches, and all 176/176 `CloudApi` signatures against upstream on every push.
- **Runnable Multi-Platform Artifacts**: Dedicated GitHub Actions workflows build and attach portable Server+CLI+Web bundles, 5-platform zero-Node SEA binaries, 5-platform LodyNest & Lody OSS desktop installers, multi-arch Docker images, and unified `SHA256SUMS.txt` without requiring proprietary signing secrets.

## Installation & Quick Start

### Option 1: Download Prebuilt Releases or Docker Image

Download directly runnable artifacts from **[GitHub Releases](https://github.com/noxsk/LodyNest/releases)**:

- **Desktop Installers (LodyNest Multi-Server & Upstream Lody OSS)**: `.dmg` / `.zip` (macOS arm64/x64), `.exe` (Windows x64), `.AppImage` / `.deb` (Linux x64/arm64)
- **Standalone Zero-Node Executables (Node 26 SEA)**: `lodynest-standalone-<ver>-{linux,darwin,win32}-{x64,arm64}.{tar.gz,zip}` (bundles `web-dist/`)
- **Portable Server + Unified CLI + Web SPA**: `lodynest-server-cli-<ver>.tar.gz` / `.zip`
- **Multi-Arch Docker Image (`linux/amd64`, `linux/arm64`)**:

```bash
docker pull ghcr.io/noxsk/lodynest:latest
```

> **macOS note**: Community desktop builds are unsigned. On first launch, if prompted by Gatekeeper, clear the quarantine attribute with `xattr -dr com.apple.quarantine /Applications/LodyNest.app`.

### Option 2: Deploy a Self-Hosted Hub on a VPS

```bash
# 1. Initialize Private Root CA, multi-SAN Leaf cert, admin credentials & initial invite code
lodynest server init --public-ip <YOUR_PUBLIC_IP> --port 8443

# 2. Start the single-origin HTTPS gateway (plus embedded Streams, Blob Edge, Preview Proxy & Convex)
lodynest server start
```

Open `https://<YOUR_PUBLIC_IP>:8443/bootstrap` to download the Root CA (`.crt` or Apple `.mobileconfig`) for browser/mobile trust, or copy the printed `lodynest://v1?...` Bootstrap URI for CLI and Desktop clients.

### Option 3: Connect a Machine (Local, Cloud, or Headless SSH)

```bash
# A. Serverless Local mode (no hub server required; works on headless SSH boxes too)
lodynest cloud mode local
lodynest cloud daemon template --local --platform systemd --install

# B. Connect to a self-hosted LodyNest hub via live TLS SPKI SHA-256 pinning (zero MITM)
lodynest cloud connect "lodynest://v1?url=...&ca=..." --name my-vps

# Headless terminal login or one-command machine pairing (no browser required)
lodynest cloud login --email you@example.local --password-stdin
# or: lodynest cloud pair --token ln_pair_... --machine-name gpu-node-01

# Install systemd / launchd autostart daemon preserving NODE_EXTRA_CA_CERTS & LODY_DATA_DIR
lodynest cloud daemon template --platform systemd --install
```

For full server configuration, Tailscale / private DERP setup, Docker Compose templates, and from-source build instructions, see **[`lodynest/README.md`](./lodynest/README.md)**.

## Repository

### LodyNest Self-Hosted Layer

- [`lodynest/`](./lodynest/README.md) — Isolated self-hosted cloud hub, clients, deployment templates, and upstream contract guards:
  - `lodynest/packages/pki` — Pure-Node X.509 v3 Private CA/Leaf, SPKI pinning, Bootstrap URI & `.mobileconfig`
  - `lodynest/packages/runtime-env-shim` — Vite AST shim & `/runtime-env.js` generator for single-origin clients
  - `lodynest/packages/streams-gateway` — WAL `node:sqlite` Durable Streams, Ed25519 JWT & LSCE v2 / Content v0 E2EE admission
  - `lodynest/packages/blob-edge` — Local disk avatars, session images, 16 MiB multipart uploads & encrypted chunks
  - `lodynest/packages/tailscale-bridge` — SSRF-guarded `/preview-proxy`, `--verify-clients` DERP helper & dynamic SAN cert sync
  - `lodynest/packages/server` — Single-origin HTTPS/WS gateway, Convex auth bridge & managed runtime supervisor
  - `lodynest/packages/cli` — Unified `lodynest` CLI (`server`, `cloud`, headless/local modes, autostart templates & upstream pass-through)
  - `lodynest/packages/convex-backend` — Complete 30/30 namespace (176/176 function) Convex backend & Better Auth HTTP router
  - `lodynest/apps/` — Native-fused Web SPA (`@lodynest/web`) and Electron multi-server desktop launcher (`@lodynest/desktop`)
  - `lodynest/deploy/` & `lodynest/scripts/` — `systemd`, `launchd`, Docker templates, build/SEA packagers & upstream drift guards
- `.github/workflows/lodynest-ci.yml` & `.github/workflows/lodynest-release.yml` — Zero-conflict CI and multi-platform runnable release pipelines

### Upstream Lody Workspace (Unmodified)

- `apps/cli` — Connect machines and run coding agents
- `apps/electron` — Lody desktop app
- [`apps/mobile`](apps/mobile/README.md) — Native iOS and Android clients
- [`apps/mobile-capacitor`](apps/mobile-capacitor/README.md) — Capacitor cloud client for iOS and Android
- `packages/client-e2ee` — Shared browser/mobile cloud E2EE composition
- `packages/components` — Shared workspace UI
- `packages/ui` — Base UI primitives and StyleX design tokens
- `packages/platform` — Platform capabilities and integrations
- `packages/shared` — Shared schemas, protocols, and utilities
- `packages/cloud-api` — Optional-cloud protocol names and DTOs
- `packages/e2ee-core` — End-to-end encryption library ([reading guide](packages/e2ee-core/README.md))
- `packages/e2ee-client`, `packages/e2ee-machine-sharing`, `packages/e2ee-lab` — E2EE hosts, sharing policy & test probes
- `packages/turn-diff-store`, `packages/loro-streams-rpc`, `packages/iroh-native` — Snapshots, Loro Streams RPC & native iroh transport
- `packages/acp-extension-{core,kimi,pi}` — ACP extension submodule workspaces
- `site-docs` — Website, documentation, and blog
- [`skills`](skills/README.md) — Official Agent skills submodule (`LodyAI/skills`)

See [CONTRIBUTING.md](./CONTRIBUTING.md) for upstream development setup and contribution guidelines.

## Upstream Project & Acknowledgements

- **[Lody (`LodyAI/Lody`)](https://github.com/LodyAI/Lody)** ([lody.ai](https://lody.ai)) — LodyNest is forked from and synced with upstream Lody (currently aligned with `v0.113.1` / `9710afc1c`) under the [Apache License 2.0](./LICENSE). Deep gratitude to the Lody team and all upstream contributors for designing and open-sourcing Lody's local-first agent workspace, ACP ecosystem, multi-session orchestration, Code Collab workflow, and post-quantum E2EE architecture.
- **[Loro](https://loro.dev/)** — Thank you to the Loro team for the CRDT and Durable Streams foundation that powers collaborative state synchronization in Lody.
- **[Innei's `lody-ios`](https://github.com/Innei/lody-ios)** — Preserved upstream acknowledgement: Lody's native iOS client in [`apps/mobile`](apps/mobile/README.md) is built directly on [Innei](https://github.com/Innei)'s `lody-ios`, with Android reusing a provenance-tracked snapshot of its Loro/Flock runtime. Upstream licenses, notices, and additional acknowledgements are preserved in [mobile credits](apps/mobile/README.md#credits-and-origins).
