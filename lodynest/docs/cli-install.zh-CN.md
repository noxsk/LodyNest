# LodyNest CLI 安装与 Mesh 组网指南

<p>
  <a href="./cli-install.md">English</a> | <b>简体中文</b>
  &nbsp;·&nbsp;
  <a href="../../README.zh-CN.md">项目首页</a>
  &nbsp;·&nbsp;
  <a href="../README.md">LodyNest 说明</a>
</p>

本文说明如何安装 `lodynest` 命令行工具，以及如何通过 `8787` 端口使用 Mesh 组网连接个人设备或搭建团队协作网络。

## 目录

- [1. 选择安装包](#1-选择安装包)
- [2. Debian / Ubuntu 脚本安装](#2-debian--ubuntu-脚本安装)
  - [2.1 快速安装](#21-快速安装)
  - [2.2 参数与环境变量](#22-参数与环境变量)
  - [2.3 升级与卸载](#23-升级与卸载)
- [3. 手动安装与其他平台](#3-手动安装与其他平台)
  - [3.1 Linux 手动安装](#31-linux-手动安装)
  - [3.2 macOS](#32-macos)
  - [3.3 Windows](#33-windows)
  - [3.4 Docker 与源码运行](#34-docker-与源码运行)
- [4. Mesh 组网使用说明（端口 8787）](#4-mesh-组网使用说明端口-8787)
  - [4.1 个人模式与团队模式对比](#41-个人模式与团队模式对比)
  - [4.2 个人模式：连接自己的多台设备](#42-个人模式连接自己的多台设备)
  - [4.3 团队模式：部署团队中心或从个人模式切换](#43-团队模式部署团队中心或从个人模式切换)
  - [4.4 成员邀请、移除、审计与备份](#44-成员邀请移除审计与备份)
  - [4.5 共享工作区或会话](#45-共享工作区或会话)
  - [4.6 设备移除、本机屏蔽与离线行为](#46-设备移除本机屏蔽与离线行为)
  - [4.7 配置 systemd 后台服务](#47-配置-systemd-后台服务)
  - [4.8 桌面端配合与防火墙说明](#48-桌面端配合与防火墙说明)
- [5. 独立服务端（8443）与数据迁移命令速查](#5-独立服务端8443与数据迁移命令速查)

---

## 1. 选择安装包

[GitHub Releases](https://github.com/snwct/LodyNest/releases) 提供两种 CLI 压缩包：

| 类型 | 文件名 | Node.js 要求 | 包含内容 | 适用场景 |
| --- | --- | --- | --- | --- |
| **Standalone（默认）** | `lodynest-standalone-<ver>-<os>-<arch>.tar.gz` / `.zip` | 不需要（内置运行时，Linux 需 glibc ≥ 2.28） | `lodynest` 可执行文件、`web-dist/` 前端静态资源、`convex-deploy-bundle.json.br` | 运行 Mesh 节点或团队中心、部署独立服务端、管理连接与迁移数据 |
| **Portable** | `lodynest-server-cli-<ver>.tar.gz` / `.zip` | Node.js `22.23.4+`（`<23`）、`24.22.1+`（`<25`）或 `26.12.1+`（`<27`） | 运行时源码包、上游 `vendor-cli/`、`web-dist/`、`deploy/` 模板 | 需要在该 Linux 机器上直接通过 `lodynest start`、`lodynest daemon start` 或 `lodynest host` 运行本地 Coding Agent |

> Debian 12、Ubuntu 22.04 / 24.04 默认 `apt` 仓库中的 Node.js 版本偏旧（v12–v18），无法直接运行 Portable 版。如果只是部署 Mesh 节点或服务端，安装默认的 **Standalone** 版即可。

---

## 2. Debian / Ubuntu 脚本安装

脚本路径：[`lodynest/scripts/install.sh`](../scripts/install.sh)  
支持环境：Debian 10+、Ubuntu 20.04+、WSL2 Ubuntu 及同系发行版（`x86_64/amd64`、`aarch64/arm64`）。

### 2.1 快速安装

```bash
# 安装到当前用户目录（~/.local/share/lodynest 与 ~/.local/bin/lodynest，无需 sudo）
curl -fsSL https://raw.githubusercontent.com/snwct/LodyNest/main/lodynest/scripts/install.sh | bash

# 安装到系统目录（/usr/local/lib/lodynest 与 /usr/local/bin/lodynest）
curl -fsSL https://raw.githubusercontent.com/snwct/LodyNest/main/lodynest/scripts/install.sh | sudo bash

# 安装 Portable 版（需预先安装符合版本要求的 Node.js）
curl -fsSL https://raw.githubusercontent.com/snwct/LodyNest/main/lodynest/scripts/install.sh | sudo bash -s -- --mode portable
```

生产环境也可先下载脚本检查后再执行：

```bash
curl -fsSLO https://raw.githubusercontent.com/snwct/LodyNest/main/lodynest/scripts/install.sh
less install.sh
chmod +x install.sh
sudo ./install.sh
```

安装后检查版本：

```bash
lodynest --version
lodynest --help
```

如果使用用户目录安装且 `~/.local/bin` 不在 `PATH` 中，可将以下配置加入 `~/.bashrc` 或 `~/.profile`：

```bash
export PATH="$HOME/.local/bin:$PATH"
```

### 2.2 参数与环境变量

可通过 `bash -s -- <参数>` 或环境变量传入配置：

| 参数 | 环境变量 | 说明 |
| --- | --- | --- |
| `--version <ver>` | `LODYNEST_VERSION` | 安装指定版本或 Tag（如 `0.1.0-beta.2`），跳过 GitHub Releases 查询 |
| `--prerelease` | `LODYNEST_PRERELEASE=1` | 存在正式版时仍安装最新预发布版本（若尚无正式版，默认也会回退到最新预发布版） |
| `--mode <standalone\|portable>` | `LODYNEST_MODE` | 安装包类型，默认 `standalone` |
| `--system` / `--user` | — | 指定安装到 `/usr/local` 或 `~/.local` |
| `--install-dir <dir>` | `LODYNEST_INSTALL_DIR` | 自定义程序目录 |
| `--bin-dir <dir>` | `LODYNEST_BIN_DIR` | 自定义 `lodynest` 命令所在目录 |
| `--no-apt` | — | 缺少 `curl`、`tar`、`gzip`、`ca-certificates` 时不调用 `apt-get` 自动补装 |
| `--uninstall` | — | 卸载 CLI（保留 `~/.lodynest` 下的配置与数据） |
| — | `GITHUB_TOKEN` | 可选，避免共享 IP 触发 GitHub API 匿名请求限流 |
| — | `LODYNEST_REPO` | 可选，指定自定义仓库（默认 `snwct/LodyNest`） |

脚本下载发行包后会自动核对同版本的 `SHA256SUMS.txt`，在临时目录完成解压和校验后再替换安装目录；替换失败会自动恢复原目录。

示例（固定版本并指定安装位置）：

```bash
curl -fsSL https://raw.githubusercontent.com/snwct/LodyNest/main/lodynest/scripts/install.sh \
  | sudo bash -s -- --version 0.1.0-beta.2 --install-dir /opt/lodynest --bin-dir /usr/local/bin
```

### 2.3 升级与卸载

重新运行同一条安装命令即可覆盖升级，`~/.lodynest` 数据不受影响：

```bash
curl -fsSL https://raw.githubusercontent.com/snwct/LodyNest/main/lodynest/scripts/install.sh | sudo bash
```

卸载：

```bash
# 系统目录卸载
curl -fsSL https://raw.githubusercontent.com/snwct/LodyNest/main/lodynest/scripts/install.sh | sudo bash -s -- --uninstall

# 用户目录卸载
curl -fsSL https://raw.githubusercontent.com/snwct/LodyNest/main/lodynest/scripts/install.sh | bash -s -- --uninstall
```

---

## 3. 手动安装与其他平台

### 3.1 Linux 手动安装

以 `0.1.0-beta.2`、`linux-x64`（ARM64 请改为 `arm64`）为例：

```bash
VERSION="0.1.0-beta.2"
TAG="lodynest-v${VERSION}"
ARCH="x64"   # ARM64 请改为 arm64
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

如果安装 **Portable 版**（需 Node.js `22.23.4+` / `24.22.1+` / `26.12.1+`）：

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

> Portable 版的 `bin/lodynest` 会按自身所在目录查找上级 `packages/`，因此请使用上面的 `exec` 包装脚本，不要直接软链接到 `/usr/local/bin`。

### 3.2 macOS

从 [GitHub Releases](https://github.com/snwct/LodyNest/releases) 下载 `darwin-arm64`（Apple Silicon）或 `darwin-x64`（Intel）压缩包：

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

在 PowerShell 中下载并校验 `lodynest-standalone-<ver>-win32-x64.zip`：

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

将 `$env:LOCALAPPDATA\LodyNest\lodynest-standalone-<ver>-win32-x64` 添加到用户环境变量 `PATH` 后，即可在终端直接运行 `lodynest`。

### 3.4 Docker 与源码运行

Docker 镜像（支持 `linux/amd64` 与 `linux/arm64`）：

```bash
docker pull ghcr.io/snwct/lodynest:0.1.0-beta.2
docker run --rm ghcr.io/snwct/lodynest:0.1.0-beta.2 --version
```

Compose 配置参考 [`lodynest/deploy/docker-compose.yml`](../deploy/docker-compose.yml)。

从源码运行（需安装符合 `lodynest/package.json` 要求的 Node.js）：

```bash
git clone https://github.com/snwct/LodyNest.git
cd LodyNest/lodynest
node packages/cli/bin/lodynest.mjs --version

# 可选：打包单文件可执行程序
node scripts/build-sea.mjs --archive
```

---

## 4. Mesh 组网使用说明（端口 8787）

Mesh 组网用于在多台设备之间直接共享和运行本地工作区：

- 原有本地工作区（`lw_*`）保持原样，连入网络后会在工作区列表中并列挂载远端设备的工作区。
- 成员、设备绑定与共享权限记录在内置 `node:sqlite` 签名日志中，不需要额外部署外部数据库或 Convex。
- 控制接口、节点直连、加密 WebSocket 中继和会话加密副本共用 `TCP 8787` 端口，与 `8443` 端口的独立服务端使用不同目录（`~/.lodynest/mesh` 与 `~/.lodynest/server`），互不影响。

### 4.1 个人模式与团队模式对比

| 项目 | 个人模式（`personal`） | 团队模式（`team`） |
| --- | --- | --- |
| **账号方式** | 单账号，按设备密钥识别身份，无需注册邮箱密码 | 多成员账号（`owner` / `admin` / `member`） |
| **中心节点** | 任意一台可访问的个人设备即可兼任（默认 `8787`，被占用时可自动换用空闲端口） | 需指定一台常在线设备作为团队中心，固定监听 `8787`（或 `--port` 指定端口） |
| **默认可见范围** | 已配对设备可访问本人全部工作区与会话 | 默认仅显示成员列表；跨账号访问工作区或会话需由所有者主动共享 |
| **接入方式** | 一次性配对链接（`lodynest://pair/v1?...`）或局域网 8 位配对码 | 团队邀请链接（`lodynest://invite/v1?...`），支持预签自动通过或管理员手动审批 |
| **后续切换** | 可随时切换为团队模式，保留已有设备与工作区 | 支持备用只读节点（`standby`）、恢复只读模式（`recovery-readonly`）、备份与审计记录 |

> 所有 `lodynest mesh` 和 `lodynest team` 命令默认读写 `~/.lodynest/mesh`，可通过 `--data-dir <dir>` 或环境变量 `LODYNEST_MESH_DATA_DIR` 修改，并支持 `--json` 输出。

---

### 4.2 个人模式：连接自己的多台设备

#### 1. 在第一台设备上创建并启动网络

```bash
# 创建个人网络（加 --strict-port 可禁止端口占用时自动换端口）
lodynest mesh create \
  --mode personal \
  --name "My Mesh" \
  --port 8787 \
  --device-name "home-server"

lodynest mesh status

# 前台启动监听（长期运行建议参考 4.7 节配置 systemd）
lodynest mesh start --listen-host 0.0.0.0
```

#### 2. 生成配对码

```bash
# 生成一次性配对链接（默认 300 秒有效）
lodynest mesh pair --ttl-sec 300

# 同时生成同局域网 8 位配对码（输错 3 次自动失效）
lodynest mesh pair --lan-code --ttl-sec 180
```

配对链接中的密钥只用于在两端派生配对请求与确认密钥，不会明文发往中心或中继。

#### 3. 在其他电脑或远程服务器上加入

个人电脑接入：

```bash
lodynest mesh join "lodynest://pair/v1?c=..." \
  --role personal \
  --device-name "work-laptop"
```

远程 Linux / GPU 服务器接入（建议使用 `--role headless-host`）：

```bash
lodynest mesh join "lodynest://pair/v1?c=..." \
  --role headless-host \
  --device-name "gpu-node-01"
```

说明：
- `--role headless-host` 将该机器限制为仅承载工作区与 Agent 运行，不允许管理团队成员或对外发起跨账号共享，适合放在云主机或共享服务器上。
- 执行 `mesh join <pair-uri>` 后，终端会打印本次请求的设备短指纹，需在已有设备（例如桌面端「设置 → Mesh 组网」）核对并点击确认批准。新接入设备默认只发起出站连接，不开启入站监听。
- 8 位局域网配对码通过局域网 mDNS 广播发现，供桌面端在同一 Wi-Fi / 局域网内配对使用；SSH 纯终端环境请使用 `lodynest://pair/v1?...` 配对链接或团队邀请链接。

---

### 4.3 团队模式：部署团队中心或从个人模式切换

团队模式需要一台长期在线的机器担任主中心（Primary Center，默认 `TCP 8787`），负责账号登录、成员目录、设备吊销、15 分钟在线租约与加密中继。

#### 直接创建团队中心

```bash
lodynest mesh create \
  --mode team \
  --port 8787 \
  --name "Engineering" \
  --display-name "Alice" \
  --email "alice@example.com" \
  --password "<至少8位密码>" \
  --device-name "mesh-center-01"

lodynest mesh start --role primary --listen-host 0.0.0.0
```

#### 将已有个人网络切换为团队模式

已有 `networkId`、已配对设备和本地工作区都会直接保留：

```bash
lodynest mesh upgrade-team \
  --email "alice@example.com" \
  --password "<至少8位密码>" \
  --name "Alice"

lodynest mesh status
```

#### 中心节点角色（`--role`）

- `--role primary`（默认）：主中心，处理成员与权限日志写入，并签发 15 分钟有效期的主中心租约。
- `--role standby`：只读备用节点，同步控制日志并提供加密 WebSocket 中继，不接受控制面写入，也不续签租约。
- `--role recovery-readonly`：备份恢复后的只读核对模式，先从在线节点同步最新撤销记录，再由所有者提升 `controlTerm` 切回主中心。

```bash
lodynest mesh start --role standby --listen-host 0.0.0.0
```

---

### 4.4 成员邀请、移除、审计与备份

以下命令由团队 `owner` 或 `admin` 执行：

#### 1. 生成邀请链接

```bash
# 默认模式（signed-offer）：由管理员设备预先签名，管理员离线时受邀人也能直接加入
lodynest team invite \
  --role member \
  --uses 1 \
  --ttl-hours 24 \
  --approval signed-offer \
  --email "bob@example.com" \
  --note "Backend onboarding"

# 人工确认模式（explicit）：受邀人提交后需管理员核对校验码并手动批准
lodynest team invite \
  --role admin \
  --uses 1 \
  --ttl-hours 12 \
  --approval explicit \
  --email "carol@example.com"
```

#### 2. 成员加入团队

受邀成员在自己的设备上运行：

```bash
lodynest mesh join "lodynest://invite/v1?c=..." \
  --email "bob@example.com" \
  --password "<登录密码>" \
  --display-name "Bob" \
  --device-name "bob-ubuntu" \
  --role personal        # 远程服务器请改为 headless-host
```

#### 3. 查看成员、移除账号、审计与备份

```bash
# 查看成员列表及各账号的 accountId
lodynest team members

# 移除成员（同时吊销该账号下所有设备，已有共享立即失效；若日后重新受邀加入会分配新成员实例，旧权限不会恢复）
lodynest team remove <accountId> --reason "left-team"

# 查看最近 100 条控制面操作记录（仅含管理元数据，不含会话内容）
lodynest team audit

# 导出团队中心备份文件（权限自动设为 0600）
lodynest team backup --out /var/backups/lodynest-team-backup.json
```

---

### 4.5 共享工作区或会话

团队模式下，中心节点和管理员都无法读取他人的私有工作区，也不能代他人授权。共享权限只能由工作区所属成员在自己的个人设备上签发。

#### 1. 添加共享（`lodynest mesh share`）

先通过 `lodynest team members` 查到对方的 `<accountId>`：

```bash
# 仅共享单条会话（只读，且强制走中继以隐藏本机 IP）
lodynest mesh share <workspaceId> \
  --to <accountId> \
  --session <sessionId> \
  --capabilities read \
  --relay-only

# 共享指定的多条会话，允许评论与运行 Agent（敏感工具默认仍需所有者确认）
lodynest mesh share <workspaceId> \
  --to <accountId> \
  --sessions <sessionId1>,<sessionId2> \
  --capabilities read,propose,execute

# 共享整个工作区，并自动包含后续新建的会话
lodynest mesh share <workspaceId> \
  --to <accountId> \
  --include-future \
  --capabilities read,propose
```

常用参数说明：

| 参数 / 权限 | 作用 | 默认限制 |
| --- | --- | --- |
| `read`（默认） | 查看会话消息、附件与实时输出 | 仅开放被共享会话的解密密钥 |
| `propose` | 包含 `read`，允许添加批注或草稿 | 不能启动或操作 Agent |
| `execute` | 包含 `read` 与 `propose`，允许发送消息和启停 Agent | 默认启用 `owner-approve-sensitive`（敏感工具调用需本机所有者确认）；加 `--inherit-tool-policy` 才会沿用会话原有策略 |
| `terminal` / `files` | 访问宿主机终端或任意文件 | 需要本机全局开关开启，且在共享命令中显式包含该权限 |
| `--relay-only` | 强制走加密中继转发 | 不建立点对点直连，避免向对方暴露本机局域网或公网 IP |

#### 2. 查看、取消共享与转移会话执行节点

```bash
# 查看已发出的共享列表
lodynest mesh grants

# 取消共享（后续新消息会自动轮换会话密钥）
lodynest mesh revoke-grant <grantId>

# 将某条会话后续的 Agent 执行节点转移到另一台设备
lodynest mesh migrate-execution <workspaceId> <sessionId> --to <targetDeviceId>
```

---

### 4.6 设备移除、本机屏蔽与离线行为

```bash
# 查看网络内所有已配对设备
lodynest mesh devices

# 从网络中正式移除丢失或停用的设备
lodynest mesh revoke-device <deviceId> --reason "laptop-lost"

# 在本机单方面屏蔽某台设备（中心离线时也会在本机立即断开连接）
lodynest mesh block-peer <deviceId> --reason "blocked"

# 取消本机屏蔽
lodynest mesh unblock-peer <deviceId>
```

中心离线时的行为边界：
- **跨账号共享最多维持 15 分钟**：跨账号访问需要主中心签发的 15 分钟在线租约（同时校验系统时间与单调时钟），超时后暂停跨账号访问，连接恢复后自动续期。
- **同一账号下的个人设备**：中心短暂不可达时，已配对的个人设备之间仍可保持直连（运行 Agent 最长 4 小时，只读查看最长 24 小时），本机自身工作区不受影响。

---

### 4.7 配置 systemd 后台服务

在 Debian / Ubuntu 服务器上，可以使用独立系统账号托管 Mesh 中心或常驻节点：

```bash
# 1. 创建运行账号与数据目录
sudo useradd --system --no-create-home --shell /usr/sbin/nologin lodynest || true
sudo install -d -o lodynest -g lodynest -m 0700 /var/lib/lodynest-mesh

# 2. 初始化网络（作为成员或执行节点时改为执行 mesh join）
sudo -u lodynest lodynest mesh create \
  --mode team \
  --port 8787 \
  --name "Team Mesh" \
  --email "owner@example.com" \
  --password "<至少8位密码>" \
  --data-dir /var/lib/lodynest-mesh

# 3. 创建 systemd 服务文件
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

# 4. 启动并设置开机自启
sudo systemctl daemon-reload
sudo systemctl enable --now lodynest-mesh
sudo systemctl status lodynest-mesh
sudo journalctl -u lodynest-mesh -f
```

如果安装在当前用户目录（`~/.local/bin/lodynest`），可将单元文件放在 `~/.config/systemd/user/lodynest-mesh.service`，使用 `systemctl --user enable --now lodynest-mesh` 启动，并执行 `loginctl enable-linger "$USER"` 保持退出 SSH 后继续运行。

---

### 4.8 桌面端配合与防火墙说明

- **桌面端操作入口**：打开 LodyNest 桌面端「**设置 → Mesh 组网**」（或顶部菜单栏「Mesh 组网」），可以直接启停个人组网、创建或切换团队中心、生成配对码、批准新设备、发送团队邀请以及管理工作区共享。
- **防火墙端口**：
  - 担任中心节点或需要接受外部直连的机器，放行 **`8787/tcp`**（如 `sudo ufw allow 8787/tcp`）。
  - 仅主动向外连接中心节点的普通客户端机器，不需要开放入站端口。
  - 如果设备已处在同一 **Tailscale** 网络内，可以直接通过 Tailscale IP 或 MagicDNS 通信，无需在公网暴露 `8787` 端口。

---

## 5. 独立服务端（8443）与数据迁移命令速查

除 Mesh 组网（`8787`）外，`lodynest` 也支持部署基于 Convex 的独立 HTTPS 服务端（默认 `8443`）以及本地数据互转：

```bash
# 1. 启动本机服务端并同时上线本机 Agent
lodynest host --port 8443

# 或在 VPS 上分别初始化并启动服务端
lodynest server init --public-ip <YOUR_PUBLIC_IP> --port 8443
lodynest server start
lodynest server daemon template --platform systemd --user lodynest

# 2. 客户端连接 8443 服务端
lodynest cloud connect "lodynest://v1?url=...&ca=..." --name my-vps
lodynest cloud login --email you@example.local --password-stdin
# 或使用机器配对令牌：
lodynest cloud pair --token ln_pair_... --machine-name gpu-node-01

# 安装客户端后台服务
lodynest cloud daemon template --platform systemd --install

# 切回纯本地模式
lodynest cloud mode local

# 3. 在原版 Lody 与 LodyNest 本地目录之间迁移合并数据
lodynest migrate inspect
lodynest migrate plan --from lody-oss --to lodynest-local
lodynest migrate apply --from lody-oss --to lodynest-local --on-conflict merge --yes
```

关于 Tailscale 预览代理（`/preview-proxy`）、私有 DERP 配置与服务端架构说明，见 [`lodynest/README.md`](../README.md)。
