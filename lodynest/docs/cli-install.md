# LodyNest CLI & Mesh Networking Guide

<p>
  <b>English</b> | <a href="./cli-install.zh-CN.md">简体中文</a>
  &nbsp;·&nbsp;
  <a href="../../README.md">Project Home</a>
  &nbsp;·&nbsp;
  <a href="../README.md">LodyNest Overview</a>
</p>

This guide covers installing the `lodynest` CLI and setting up Mesh networking on port `8787` for personal multi-device access or team collaboration.

## Contents

- [1. Choosing a Package](#1-choosing-a-package)
- [2. Debian & Ubuntu Installer Script](#2-debian--ubuntu-installer-script)
  - [2.1 Quick Install](#21-quick-install)
  - [2.2 Flags & Environment Variables](#22-flags--environment-variables)
  - [2.3 Updating & Uninstalling](#23-updating--uninstalling)
- [3. Manual Setup & Other Platforms](#3-manual-setup--other-platforms)
  - [3.1 Linux Manual Install](#31-linux-manual-install)
  - [3.2 macOS](#32-macos)
  - [3.3 Windows](#33-windows)
  - [3.4 Docker & Running from Source](#34-docker--running-from-source)
- [4. Mesh Networking (Port 8787)](#4-mesh-networking-port-8787)
  - [4.1 Personal vs. Team Mode](#41-personal-vs-team-mode)
  - [4.2 Personal Mode: Connecting Your Own Devices](#42-personal-mode-connecting-your-own-devices)
  - [4.3 Team Mode: Running a Team Center or Switching Modes](#43-team-mode-running-a-team-center-or-switching-modes)
  - [4.4 Member Invites, Removal, Audit & Backup](#44-member-invites-removal-audit--backup)
  - [4.5 Sharing Workspaces & Sessions](#45-sharing-workspaces--sessions)
  - [4.6 Device Removal, Local Blocking & Offline Behavior](#46-device-removal-local-blocking--offline-behavior)
  - [4.7 Running as a systemd Service](#47-running-as-a-systemd-service)
  - [4.8 Desktop App & Firewall Notes](#48-desktop-app--firewall-notes)
- [5. Dedicated Cloud Hub (8443) & Data Migration Reference](#5-dedicated-cloud-hub-8443--data-migration-reference)

---

## 1. Choosing a Package

[GitHub Releases](https://github.com/snwct/LodyNest/releases) provides two CLI packages:

| Package | Filename | Node.js Requirement | Contents | When to Use |
| --- | --- | --- | --- | --- |
| **Standalone (default)** | `lodynest-standalone-<ver>-<os>-<arch>.tar.gz` / `.zip` | None (self-contained binary; Linux requires glibc ≥ 2.28) | `lodynest` binary, `web-dist/` static web assets, `convex-deploy-bundle.json.br` | Running a Mesh node or Team Center, hosting a server, managing profiles, or migrating local data |
| **Portable** | `lodynest-server-cli-<ver>.tar.gz` / `.zip` | Node.js `22.23.4+` (`<23`), `24.22.1+` (`<25`), or `26.12.1+` (`<27`) | Runtime packages, upstream `vendor-cli/`, `web-dist/`, `deploy/` templates | Linux hosts that also run local Coding Agents directly via `lodynest start`, `lodynest daemon start`, or `lodynest host` |

> Default `apt` Node.js builds on Debian 12 and Ubuntu 22.04 / 24.04 (v12–v18) are older than what the Portable bundle requires. Unless this machine needs to run upstream `vendor-cli` directly, use the default **Standalone** binary.

---

## 2. Debian & Ubuntu Installer Script

Script path: [`lodynest/scripts/install.sh`](../scripts/install.sh)  
Supported systems: Debian 10+, Ubuntu 20.04+, WSL2 Ubuntu, and compatible derivatives (`x86_64/amd64` and `aarch64/arm64`).

### 2.1 Quick Install

```bash
# User install (~/.local/share/lodynest and ~/.local/bin/lodynest, no sudo)
curl -fsSL https://raw.githubusercontent.com/snwct/LodyNest/main/lodynest/scripts/install.sh | bash

# System-wide install (/usr/local/lib/lodynest and /usr/local/bin/lodynest)
curl -fsSL https://raw.githubusercontent.com/snwct/LodyNest/main/lodynest/scripts/install.sh | sudo bash

# Portable bundle (requires a supported Node.js version)
curl -fsSL https://raw.githubusercontent.com/snwct/LodyNest/main/lodynest/scripts/install.sh | sudo bash -s -- --mode portable
```

To review the script before running it:

```bash
curl -fsSLO https://raw.githubusercontent.com/snwct/LodyNest/main/lodynest/scripts/install.sh
less install.sh
chmod +x install.sh
sudo ./install.sh
```

Check the installed CLI:

```bash
lodynest --version
lodynest --help
```

If `~/.local/bin` is not in your `PATH` after a user install, add it to `~/.bashrc` or `~/.profile`:

```bash
export PATH="$HOME/.local/bin:$PATH"
```

### 2.2 Flags & Environment Variables

Pass flags via `bash -s -- <flags>` or set environment variables:

| Flag | Environment Variable | Description |
| --- | --- | --- |
| `--version <ver>` | `LODYNEST_VERSION` | Install a specific version or release tag (e.g. `0.1.0-beta.2`) without querying the GitHub API |
| `--prerelease` | `LODYNEST_PRERELEASE=1` | Install the latest prerelease even when a stable release exists (also used automatically if no stable release has been published yet) |
| `--mode <standalone\|portable>` | `LODYNEST_MODE` | Package type (`standalone` by default) |
| `--system` / `--user` | — | Install under `/usr/local` or `~/.local` |
| `--install-dir <dir>` | `LODYNEST_INSTALL_DIR` | Custom installation directory |
| `--bin-dir <dir>` | `LODYNEST_BIN_DIR` | Custom directory for the `lodynest` executable |
| `--no-apt` | — | Do not run `apt-get` to install missing `curl`, `tar`, `gzip`, or `ca-certificates` |
| `--uninstall` | — | Remove the CLI (leaves `~/.lodynest` user data intact) |
| — | `GITHUB_TOKEN` | Optional token to avoid anonymous GitHub API rate limits on shared IPs |
| — | `LODYNEST_REPO` | Optional custom repository (default: `snwct/LodyNest`) |

The installer verifies downloaded archives against the release's `SHA256SUMS.txt` before extracting into a temporary directory and swapping the target path, rolling back if replacement fails.

Example with a pinned version and custom path:

```bash
curl -fsSL https://raw.githubusercontent.com/snwct/LodyNest/main/lodynest/scripts/install.sh \
  | sudo bash -s -- --version 0.1.0-beta.2 --install-dir /opt/lodynest --bin-dir /usr/local/bin
```

### 2.3 Updating & Uninstalling

Re-run the install command to update in place without touching `~/.lodynest`:

```bash
curl -fsSL https://raw.githubusercontent.com/snwct/LodyNest/main/lodynest/scripts/install.sh | sudo bash
```

Uninstall:

```bash
# System-wide
curl -fsSL https://raw.githubusercontent.com/snwct/LodyNest/main/lodynest/scripts/install.sh | sudo bash -s -- --uninstall

# User-local
curl -fsSL https://raw.githubusercontent.com/snwct/LodyNest/main/lodynest/scripts/install.sh | bash -s -- --uninstall
```

---

## 3. Manual Setup & Other Platforms

### 3.1 Linux Manual Install

Example for `0.1.0-beta.2` on `linux-x64` (replace `x64` with `arm64` on ARM64):

```bash
VERSION="0.1.0-beta.2"
TAG="lodynest-v${VERSION}"
ARCH="x64"   # use arm64 on aarch64
ASSET="lodynest-standalone-${VERSION}-linux-${ARCH}.tar.gz"
BASE="https://github.com/snwct/LodyNest/releases/download/${TAG}"

curl --proto '=https' --tlsv1.2 -fsSLO "${BASE}/${ASSET}"
curl --proto '=https' --tlsv1.2 -fsSLO "${BASE}/SHA256SUMS.txt"
grep "  ${ASSET}$" SHA256SUMS.txt | sha256sum -c -

tar -xzf "${ASSET}"
sudo rm -rf /usr/local/lib/lodynest
sudo mv "lodynest-standalone-${VERSION}-linux-${ARCH}" /usr/local/lib/lodynest
sudo ln -sfn /usr/local/lib/lodynest/lodynest /usr/local/bin/lodynest

lodynest --version
```

For the **Portable** bundle (requires Node.js `22.23.4+`, `24.22.1+`, or `26.12.1+`):

```bash
VERSION="0.1.0-beta.2"
TAG="lodynest-v${VERSION}"
ASSET="lodynest-server-cli-${VERSION}.tar.gz"
BASE="https://github.com/snwct/LodyNest/releases/download/${TAG}"

curl --proto '=https' --tlsv1.2 -fsSLO "${BASE}/${ASSET}"
curl --proto '=https' --tlsv1.2 -fsSLO "${BASE}/SHA256SUMS.txt"
grep "  ${ASSET}$" SHA256SUMS.txt | sha256sum -c -

tar -xzf "${ASSET}"
sudo rm -rf /usr/local/lib/lodynest
sudo mv "lodynest-server-cli-${VERSION}" /usr/local/lib/lodynest
sudo tee /usr/local/bin/lodynest >/dev/null <<'EOF'
#!/bin/sh
exec /usr/local/lib/lodynest/bin/lodynest "$@"
EOF
sudo chmod 0755 /usr/local/bin/lodynest
lodynest --version
```

> `bin/lodynest` in the Portable archive resolves `../packages/` relative to its own path, so use the `exec` wrapper above rather than symlinking `bin/lodynest` directly into `/usr/local/bin`.

### 3.2 macOS

Download `darwin-arm64` (Apple Silicon) or `darwin-x64` (Intel) from [GitHub Releases](https://github.com/snwct/LodyNest/releases):

```bash
VERSION="0.1.0-beta.2"
TAG="lodynest-v${VERSION}"
ARCH="$(uname -m | sed 's/x86_64/x64/')"
ASSET="lodynest-standalone-${VERSION}-darwin-${ARCH}.tar.gz"
BASE="https://github.com/snwct/LodyNest/releases/download/${TAG}"

curl --proto '=https' --tlsv1.2 -fsSLO "${BASE}/${ASSET}"
curl --proto '=https' --tlsv1.2 -fsSLO "${BASE}/SHA256SUMS.txt"
grep "  ${ASSET}$" SHA256SUMS.txt | shasum -a 256 -c -

tar -xzf "${ASSET}"
mkdir -p "$HOME/.local/share" "$HOME/.local/bin"
rm -rf "$HOME/.local/share/lodynest"
mv "lodynest-standalone-${VERSION}-darwin-${ARCH}" "$HOME/.local/share/lodynest"
xattr -dr com.apple.quarantine "$HOME/.local/share/lodynest" 2>/dev/null || true
ln -sfn "$HOME/.local/share/lodynest/lodynest" "$HOME/.local/bin/lodynest"

"$HOME/.local/bin/lodynest" --version
```

### 3.3 Windows

Download and verify `lodynest-standalone-<ver>-win32-x64.zip` in PowerShell:

```powershell
$Version = "0.1.0-beta.2"
$Tag = "lodynest-v$Version"
$Asset = "lodynest-standalone-$Version-win32-x64.zip"
$Base = "https://github.com/snwct/LodyNest/releases/download/$Tag"

Invoke-WebRequest "$Base/$Asset" -OutFile $Asset
Invoke-WebRequest "$Base/SHA256SUMS.txt" -OutFile SHA256SUMS.txt

(Get-FileHash $Asset -Algorithm SHA256).Hash.ToLower()
Select-String -Path SHA256SUMS.txt -Pattern $Asset

$Dest = "$env:LOCALAPPDATA\LodyNest"
Expand-Archive -Path $Asset -DestinationPath $Dest -Force
& "$Dest\lodynest-standalone-$Version-win32-x64\lodynest.exe" --version
```

Add `$env:LOCALAPPDATA\LodyNest\lodynest-standalone-<ver>-win32-x64` to your user `PATH` to run `lodynest` from any terminal.

### 3.4 Docker & Running from Source

Docker image (`linux/amd64` and `linux/arm64`):

```bash
docker pull ghcr.io/snwct/lodynest:0.1.0-beta.2
docker run --rm ghcr.io/snwct/lodynest:0.1.0-beta.2 --version
```

See [`lodynest/deploy/docker-compose.yml`](../deploy/docker-compose.yml) for a Compose setup.

From source (requires Node.js matching `lodynest/package.json`):

```bash
git clone https://github.com/snwct/LodyNest.git
cd LodyNest/lodynest
node packages/cli/bin/lodynest.mjs --version

# Optional: build a standalone binary archive
node scripts/build-sea.mjs --archive
```

---

## 4. Mesh Networking (Port 8787)

Mesh networking connects devices directly so you can access and run workspaces across machines without moving local data:

- Existing local workspaces (`lw_*`) remain in place; remote workspaces appear alongside them once connected.
- Membership, paired devices, and permissions are stored in an embedded `node:sqlite` signed log with no external database or Convex process required.
- Control endpoints, direct peer links, encrypted WebSocket relay, and encrypted session replicas share `TCP 8787`, using `~/.lodynest/mesh` separately from the `8443` server (`~/.lodynest/server`).

### 4.1 Personal vs. Team Mode

| Aspect | Personal Mode (`personal`) | Team Mode (`team`) |
| --- | --- | --- |
| **Accounts** | Single account identified by device keys; no email/password sign-up | Multiple accounts (`owner`, `admin`, `member`) |
| **Center Node** | Any reachable personal device can act as the center (port `8787` by default, or a free fallback port) | Runs on a designated always-on machine listening on `8787` (or explicit `--port`) |
| **Visibility** | Paired devices share access to all of your own workspaces and sessions | Members only see the member directory by default; workspace or session access requires explicit owner sharing |
| **Joining** | One-time pairing link (`lodynest://pair/v1?...`) or 8-character LAN code | Team invite link (`lodynest://invite/v1?...`) with `signed-offer` or `explicit` approval |
| **Upgrading** | Can switch to Team Mode later while keeping paired devices and workspaces | Supports `primary`, `standby`, and `recovery-readonly` roles, backups, and audit logs |

> `lodynest mesh` and `lodynest team` store state in `~/.lodynest/mesh` by default. Pass `--data-dir <dir>` or set `LODYNEST_MESH_DATA_DIR` to override, and add `--json` for scriptable output.

---

### 4.2 Personal Mode: Connecting Your Own Devices

#### 1. Create and Start a Personal Network

```bash
# Create a personal network (pass --strict-port to disable port fallback)
lodynest mesh create \
  --mode personal \
  --name "My Mesh" \
  --port 8787 \
  --device-name "home-server"

lodynest mesh status

# Run in the foreground (see Section 4.7 for systemd setup)
lodynest mesh start --listen-host 0.0.0.0
```

#### 2. Generate a Pairing Code

```bash
# One-time pairing link (valid for 300s by default)
lodynest mesh pair --ttl-sec 300

# Also generate an 8-character LAN code (locks after 3 wrong attempts)
lodynest mesh pair --lan-code --ttl-sec 180
```

The secret inside `lodynest://pair/v1?c=...` is used locally to derive request and approval keys via HKDF and is never sent in plaintext.

#### 3. Join from Another Computer or Linux Server

Personal computer:

```bash
lodynest mesh join "lodynest://pair/v1?c=..." \
  --role personal \
  --device-name "work-laptop"
```

Remote Linux / GPU host (`--role headless-host`):

```bash
lodynest mesh join "lodynest://pair/v1?c=..." \
  --role headless-host \
  --device-name "gpu-node-01"
```

Notes:
- `--role headless-host` restricts the machine to serving workspaces and running agents; it cannot manage team members or issue cross-account shares.
- After `mesh join <pair-uri>` submits a request, verify the printed short fingerprint and approve it on your existing device (for example in LodyNest Desktop under `Settings → Mesh Network`). Newly joined devices default to outbound-only connections.
- 8-character LAN codes use local mDNS discovery for pairing from LodyNest Desktop on the same network. Over SSH, use the `lodynest://pair/v1?...` link or a team invite link.

---

### 4.3 Team Mode: Running a Team Center or Switching Modes

Team Mode uses an always-on Primary Center (`TCP 8787`) for member sign-in, directory sync, revocations, 15-minute freshness leases, and encrypted WebSocket relay.

#### Create a New Team Center

```bash
lodynest mesh create \
  --mode team \
  --port 8787 \
  --name "Engineering" \
  --display-name "Alice" \
  --email "alice@example.com" \
  --password "<password-at-least-8-chars>" \
  --device-name "mesh-center-01"

lodynest mesh start --role primary --listen-host 0.0.0.0
```

#### Switch an Existing Personal Network to Team Mode

Existing paired devices, `networkId`, and local workspaces remain intact:

```bash
lodynest mesh upgrade-team \
  --email "alice@example.com" \
  --password "<password-at-least-8-chars>" \
  --name "Alice"

lodynest mesh status
```

#### Center Roles (`--role`)

- `--role primary` (default): Accepts control-log writes and signs 15-minute freshness leases.
- `--role standby`: Read-only replica and encrypted WebSocket relay; does not accept control writes or renew freshness leases.
- `--role recovery-readonly`: Used after restoring from backup to collect newer revocations from reachable peers before the owner increments `controlTerm`.

```bash
lodynest mesh start --role standby --listen-host 0.0.0.0
```

---

### 4.4 Member Invites, Removal, Audit & Backup

Run these commands as a team `owner` or `admin`:

#### 1. Create an Invite

```bash
# Default (signed-offer): pre-signed by the admin device so the invitee can join even while the admin is offline
lodynest team invite \
  --role member \
  --uses 1 \
  --ttl-hours 24 \
  --approval signed-offer \
  --email "bob@example.com" \
  --note "Backend onboarding"

# Manual approval (explicit): invitee waits until an admin verifies the code and approves
lodynest team invite \
  --role admin \
  --uses 1 \
  --ttl-hours 12 \
  --approval explicit \
  --email "carol@example.com"
```

#### 2. Join a Team

```bash
lodynest mesh join "lodynest://invite/v1?c=..." \
  --email "bob@example.com" \
  --password "<member-password>" \
  --display-name "Bob" \
  --device-name "bob-ubuntu" \
  --role personal        # use headless-host on remote servers
```

#### 3. Manage Members, Audit Log & Backups

```bash
# List team accounts and their accountIds
lodynest team members

# Remove an account (revokes all of its devices and invalidates existing shares; re-inviting later creates a new membership instance)
lodynest team remove <accountId> --reason "left-team"

# View recent control-plane audit entries (metadata only, no session content)
lodynest team audit

# Export a Team Center backup (saved with 0600 permissions)
lodynest team backup --out /var/backups/lodynest-team-backup.json
```

---

### 4.5 Sharing Workspaces & Sessions

Admins and Center operators cannot read private workspaces belonging to other members or grant access on their behalf. Only the resource owner can share from their personal device.

#### 1. Share Access (`lodynest mesh share`)

Find the member's `<accountId>` with `lodynest team members`, then grant access:

```bash
# Share one session read-only over encrypted relay (keeps host IP private)
lodynest mesh share <workspaceId> \
  --to <accountId> \
  --session <sessionId> \
  --capabilities read \
  --relay-only

# Share specific sessions with comment and agent execution access (sensitive tools still require owner approval by default)
lodynest mesh share <workspaceId> \
  --to <accountId> \
  --sessions <sessionId1>,<sessionId2> \
  --capabilities read,propose,execute

# Share a full workspace including sessions created later
lodynest mesh share <workspaceId> \
  --to <accountId> \
  --include-future \
  --capabilities read,propose
```

Capabilities and transport options:

| Option | Access | Default Restriction |
| --- | --- | --- |
| `read` (default) | View messages, attachments, and live output | Shares keys only for the selected session(s) |
| `propose` | Includes `read` plus comments and drafts | Cannot run or stop agents |
| `execute` | Includes `read` and `propose`, plus sending prompts and running agents | Uses `owner-approve-sensitive` by default (sensitive tool calls require owner approval); pass `--inherit-tool-policy` to use the session's own policy |
| `terminal` / `files` | Host terminal or arbitrary file access | Requires both the local host toggle and the explicit capability in the grant |
| `--relay-only` | Route traffic only through the encrypted relay | Skips direct peer connections so your LAN/public IP is not exposed |

#### 2. List, Revoke & Move Session Execution

```bash
# List active and revoked grants
lodynest mesh grants

# Revoke a grant (future messages rotate the session key)
lodynest mesh revoke-grant <grantId>

# Move session execution ownership to another paired device
lodynest mesh migrate-execution <workspaceId> <sessionId> --to <targetDeviceId>
```

---

### 4.6 Device Removal, Local Blocking & Offline Behavior

```bash
# List paired devices
lodynest mesh devices

# Revoke a lost or retired device across the network
lodynest mesh revoke-device <deviceId> --reason "laptop-lost"

# Block a peer on this machine immediately (works even when the Center is unreachable)
lodynest mesh block-peer <deviceId> --reason "blocked"

# Unblock a peer on this machine
lodynest mesh unblock-peer <deviceId>
```

Behavior when the Center is unreachable:
- **Cross-account shares pause after 15 minutes**: Cross-account access checks a 15-minute lease from the active Primary Center (measured against both wall and monotonic clocks) and resumes once the Center is reachable again.
- **Same-account personal devices**: Already-paired personal devices can keep talking over direct links during temporary Center outages (up to 4 hours for agent execution and 24 hours for read-only access), and local workspaces always continue working.

---

### 4.7 Running as a systemd Service

On Debian / Ubuntu servers, run the Mesh node under a dedicated system account:

```bash
# 1. Create a system user and data directory
sudo useradd --system --no-create-home --shell /usr/sbin/nologin lodynest || true
sudo install -d -o lodynest -g lodynest -m 0700 /var/lib/lodynest-mesh

# 2. Initialize the network (or run mesh join for a member / headless host)
sudo -u lodynest lodynest mesh create \
  --mode team \
  --port 8787 \
  --name "Team Mesh" \
  --email "owner@example.com" \
  --password "<password-at-least-8-chars>" \
  --data-dir /var/lib/lodynest-mesh

# 3. Write the systemd unit
sudo tee /etc/systemd/system/lodynest-mesh.service >/dev/null <<'EOF'
[Unit]
Description=LodyNest Mesh Node
After=network-online.target tailscaled.service
Wants=network-online.target

[Service]
Type=simple
User=lodynest
Group=lodynest
Environment="LODYNEST_MESH_DATA_DIR=/var/lib/lodynest-mesh"
ExecStart=/usr/local/bin/lodynest mesh start --listen-host 0.0.0.0 --data-dir /var/lib/lodynest-mesh
Restart=always
RestartSec=3
NoNewPrivileges=true
LimitNOFILE=65536

[Install]
WantedBy=multi-user.target
EOF

# 4. Enable and start
sudo systemctl daemon-reload
sudo systemctl enable --now lodynest-mesh
sudo systemctl status lodynest-mesh
sudo journalctl -u lodynest-mesh -f
```

For a user-level install (`~/.local/bin/lodynest`), place the unit at `~/.config/systemd/user/lodynest-mesh.service`, enable it with `systemctl --user enable --now lodynest-mesh`, and run `loginctl enable-linger "$USER"` so it stays running after logout.

---

### 4.8 Desktop App & Firewall Notes

- **Desktop settings**: Open **Settings → Mesh Network** (or the **Mesh Network** menu) in LodyNest Desktop to turn Personal Mesh on or off, set up or switch to a Team Center, generate pairing codes, approve pending devices, create invites, and manage shared workspaces.
- **Firewall rules**:
  - Open **`8787/tcp`** on machines acting as a Center or accepting direct inbound peer connections (e.g. `sudo ufw allow 8787/tcp`).
  - Outbound-only client machines do not need open inbound ports.
  - On **Tailscale**, nodes can connect over Tailscale IPs or MagicDNS without exposing `8787/tcp` publicly.

---

## 5. Dedicated Cloud Hub (8443) & Data Migration Reference

Alongside Mesh (`8787`), `lodynest` also supports the Convex-backed HTTPS Cloud Hub (`8443`) and local data migration:

```bash
# 1. Start a local server and connect this machine as an Agent Host
lodynest host --port 8443

# Or initialize and run a standalone VPS server
lodynest server init --public-ip <YOUR_PUBLIC_IP> --port 8443
lodynest server start
lodynest server daemon template --platform systemd --user lodynest

# 2. Connect a client machine to a Cloud Hub
lodynest cloud connect "lodynest://v1?url=...&ca=..." --name my-vps
lodynest cloud login --email you@example.local --password-stdin
# or pair with a token:
lodynest cloud pair --token ln_pair_... --machine-name gpu-node-01

# Install a background client service
lodynest cloud daemon template --platform systemd --install

# Switch back to local-only mode
lodynest cloud mode local

# 3. Merge data between Lody and LodyNest local directories
lodynest migrate inspect
lodynest migrate plan --from lody-oss --to lodynest-local
lodynest migrate apply --from lody-oss --to lodynest-local --on-conflict merge --yes
```

For Tailscale `/preview-proxy` routing, private DERP setup, and server architecture details, see [`lodynest/README.md`](../README.md).
