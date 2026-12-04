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
  <a href="./README.md">English</a> | <b>简体中文</b>
</p>
<p align="center">
  <b>基于 <a href="https://github.com/LodyAI/Lody">Lody</a> 构建的自建云端中枢与多模式客户端发行版。</b>
</p>
<p align="center">
  在任意 VPS（哪怕仅有公网 IP 与自定义端口）上一键自建完整 Lody 私有云，提供零知识端到端加密同步、Tailscale 混合组网、无显示器 SSH / 无服务器本地运行，以及与上游零修改 100% 可同步的工程架构。
</p>
<p align="center">
  <a href="https://github.com/noxsk/LodyNest/releases">
    <b>下载安装</b>
  </a>
  |
  <a href="./lodynest/README.md">
    <b>自建部署指南</b>
  </a>
  |
  <a href="https://github.com/LodyAI/Lody">
    <b>原项目地址 (LodyAI/Lody)</b>
  </a>
  |
  <a href="https://lody.ai/zh/docs/">
    <b>上游官方文档</b>
  </a>
</p>

> **原项目与致谢**
>
> 本项目直接基于 **[LodyAI/Lody](https://github.com/LodyAI/Lody)**（[lody.ai](https://lody.ai)）构建。衷心感谢 Lody 团队及所有上游贡献者将如此出色的 local-first Coding Agent 工作空间、ACP 运行时、多会话编排、Code Collab 协同与后量子 E2EE 体系开源——LodyNest 的全部核心工作区界面、Agent 运行与协议能力均源自上游 Lody。

<p align="center">
  <img src="./site-docs/public/_docs-assets/lody-readme-hero.png" alt="通过 LodyNest 在自建云端、桌面端、网页端与多台机器间运行 Coding Agents" width="100%" />
</p>

## 基于源项目 Lody 实现的额外功能

上游开源仓库 [Lody](https://github.com/LodyAI/Lody) 提供了强大的本地优先 Coding Agent 工作空间，但官方托管云后端并未开源。**LodyNest** 在**零修改上游业务源码**的前提下，于独立子树 [`lodynest/`](./lodynest/README.md) 中补齐了完整的开源自建云端与多模式客户端体系：

| 能力维度 | 上游开源 Lody (OSS) | LodyNest 新增能力 |
| :--- | :--- | :--- |
| **云端后端** | 开源构建默认为纯本地模式；官方云后端闭源 | 完整自建云端中枢：单源 HTTPS 网关、Convex 后端（**176/176 `CloudApi`**）、WAL SQLite Durable Streams、本地磁盘 Blob/附件边缘服务 |
| **公网入口与 TLS** | 依赖官方托管域名 | **零域名 / 任意公网端口**（`https://<公网IP>:8443`），纯 Node 私有 Root CA + 多 SAN Leaf 证书、SPKI SHA-256 指纹绑定与 `/bootstrap` 信任页 |
| **E2EE 云端同步** | 客户端与协议开源；云端存储闭源 | 完整 **12/12 E2EE 命名空间**、Ed25519 短时效 JWT、**LSCE v2 + Content v0** 帧准入与 `/record-boundary` 强制校验，磁盘零明文残留 |
| **远程开发预览** | 依赖 `cloudflared` 隧道 | **Tailscale 混合组网**（`@lodynest/tailscale-bridge`）：防 SSRF 认证 `/preview-proxy`、动态 SAN 证书自动同步（免重配对）、可选 `--verify-clients` 私有 DERP |
| **桌面与网页客户端** | 默认本地桌面端；无自建 Web SPA | **原生 UI 深度融合的 Web SPA 与多服务器 Electron 桌面端**：免拦截直进 Local / Cloud 模式、按服务器隔离 `userData`、固定 CA 校验、原生 `Lody → Server` 菜单与 `Settings → About → Server` 管理 |
| **CLI 与无头 / 无服务器** | 云端登录强依赖浏览器 | **无服务器本地模式**（`--local`）、自动探测 **Headless/SSH 纯终端登录与配对**、多服务器 Profile 隔离、`--install` 一键安装 `systemd`/`launchd` 守护进程 |
| **上游同步与全平台构建** | 发布流水线绑定 `LodyAI/Lody` 私有签名密钥 | **零上游源码改动** + 4 项自动化契约防漂移守卫 + 独立 GitHub Actions，无需商业证书即可产出全平台安装包、零 Node SEA 单文件与多架构 Docker 镜像 |

### 1. 零域名、单端口单源自建云端中枢

- **仅需公网 IP 与任意端口**：可在任意 VPS 上直接以 `https://<公网IP>:8443` 部署，无需域名备案、DNS 配置或占用 80/443 端口。
- **单源 HTTPS/WS 反向代理（`@lodynest/server`）**：在单一端口上统一承载 Convex RPC/WebSocket、Better Auth 与 HTTP Actions、Loro Durable Streams、Blob/附件存储、Tailscale 预览代理、`/bootstrap`、`/runtime-env.js` 与 Web SPA。
- **SQLite 优先、零外部数据库依赖**：内置 WAL `node:sqlite` Durable Streams 引擎（`@lodynest/streams-gateway`）、本地磁盘 Blob/附件边缘服务（`@lodynest/blob-edge`，支持头像、会话图片、16 MiB 分片上传与 E2EE 密文块）及托管式 `convex-local-backend`，无需部署 Postgres、Redis、S3 或强制使用 Docker。

### 2. 零 MITM 私有 PKI 与带外指纹信任引导

- **纯 Node X.509 v3 PKI（`@lodynest/pki`）**：仅依赖 Node 内置 `node:crypto` 生成 10 年期 ECDSA P-256 私有 Root CA 与多 SAN Leaf 证书（同时覆盖 IPv4、IPv6、Tailscale IP、MagicDNS 与可选域名）。
- **SPKI SHA-256 指纹绑定**：客户端通过带外 `lodynest://v1?url=...&ca=...` Bootstrap URI 在真实 TLS 握手中以常量时间校验 Root CA SPKI 指纹，防止中间人攻击，生产代码零 TLS 校验绕过。
- **一键信任引导页（`/bootstrap`）**：内置浏览器与移动端信任入口，提供 `.crt` 证书与 Apple `.mobileconfig` 描述文件下载。

### 3. 100% 上游 CloudApi 兼容与全量零知识 E2EE 后端

- **全量 CloudApi 实现（`lodynest/packages/convex-backend`）**：完整实现上游 `@lody/cloud-api` 全部 **30/30 命名空间（176/176 个函数）**，内置邀请码门禁的邮箱密码 Better Auth 登录，覆盖全部 P0 核心能力与 P1 协作能力（用量统计、Prompt 快捷方式、会话分享）。
- **完整 12 个 E2EE 命名空间**：支持签名账本、密钥信箱、Epoch 分阶段切换、加入/账号/自动/成员/机器配对、原子 CAS 机器共享、恢复保险库（完整支持恢复文件与 Argon2id 口令，跳过硬编码 `lody.ai` 的 Passkey）以及安全审计事件。
- **密码学帧准入校验**：签发 RFC 8037 Ed25519 短时效 JWT，并在 `@lodynest/streams-gateway` 中零依赖执行 **LSCE v2 + Content v0** Ed25519 帧准入与 `/record-boundary` 快照边界校验，拒绝明文或篡改帧，确保磁盘 SQLite/WAL/Blob 零明文残留。

### 4. Tailscale 混合组网与防 SSRF 远程开发预览

- **防 SSRF 认证预览代理（`@lodynest/tailscale-bridge`）**：以 `/preview-proxy/:machineId/:token/*`（支持 HTTP/WebSocket）替代 `cloudflared`，严格限定目标仅允许 Tailscale CGNAT（`100.64.0.0/10`）、ULA（`fd7a:115c:a1e0::/48`）与 `*.ts.net`，彻底防范 SSRF 攻击。
- **免重配对动态证书同步**：`lodynest server tailscale sync-certs` 在 Tailscale IP 或 MagicDNS 变更时自动重签 Leaf 证书，同时保持已绑定的 Root CA SPKI 指纹不变，所有客户端零感知、免重新配对。
- **私有 DERP 辅助配置**：`lodynest server derp config` 一键生成 Tailscale ACL `derpMap` 片段，并对自建 `derper` 强制启用 `--verify-clients` 防止开放中继滥用。

### 5. 原生 UI 深度融合与多服务器 / 无服务器桌面与 Web 客户端

- **零修改复用上游 UI 的 Web SPA（`@lodynest/web`）**：通过 `/runtime-env.js` 与 `@lodynest/runtime-env-shim` 直接复用上游 `packages/components`（彻底消除编译期硬编码后端地址），使用 Lody 原生 `@lody/ui` StyleX 打造同款登录页（复用 `LoginDitherVisual` 与 `WindowDragStrip`），并在 `Settings → About` 内无缝融入原生风格的 `Server` 管理区块。
- **多服务器 Electron 桌面端（`@lodynest/desktop`）**：启动免前置拦截，直接进入**无服务器本地模式**或当前激活的云端中枢；按服务器/模式独立隔离 `userData` 目录；通过限定主机的 `setCertificateVerifyProc` 校验私有 Root CA；同时提供原生系统菜单 `Lody → Server` 与应用内 `Settings → About → Server` 随时切换。

### 6. 无显示器 SSH、无服务器本地模式与统一 CLI

- **无服务器本地模式**：不部署任何云端中枢也能直接使用（`lodynest cloud mode local` / `lodynest --local ...`），数据按本地模式独立隔离。
- **无显示器 / SSH 原生适配**：自动识别无桌面环境、SSH 会话与 CI 环境（自动设置 `BROWSER=none`、`LODY_NO_BROWSER=1`），提供纯终端登录 `lodynest cloud login --email ... --password-stdin` 与一键远程机器配对 `lodynest cloud pair --token ...`。
- **多服务器 Profile 与守护进程自启**：支持管理多台自建中枢并自动隔离 `LODY_DATA_DIR` 与 `NODE_EXTRA_CA_CERTS`，通过 `--install` 直接安装保留环境变量的 `systemd` / `launchd` 后台服务（兼容 Node 与单文件 SEA 二进制）。

### 7. 零上游源码改动架构与全平台自动化构建发布

- **100% 零冲突上游同步**：所有 LodyNest 运行时代码全部隔离在 `lodynest/` 与独立工作流 `.github/workflows/lodynest-*.yml` 中，上游 `apps/` 与 `packages/` 保持零改动。
- **自动化契约防漂移守卫**：`npm run check:upstream-contracts` 持续校验全部 21 项 `VITE_*` 环境变量、12 项 HTTP 契约、上游补丁及 176/176 `CloudApi` 函数签名。
- **开箱即用的全平台 CI / Release 流水线**：内置独立 GitHub Actions，不依赖任何官方商业签名证书即可产出全平台桌面安装包、零 Node 单文件 SEA 可执行包、便携 Server+CLI+Web 压缩包、多架构 Docker 镜像与统一 `SHA256SUMS.txt`。

## 安装与快速开始

### 方式一：下载预编译发行包或拉取 Docker 镜像

前往 **[GitHub Releases](https://github.com/noxsk/LodyNest/releases)** 直接下载对应平台产物：

- **桌面端安装包（LodyNest 多服务器版 & 上游 Lody OSS 原生版）**：macOS（`.dmg` / `.zip`，arm64 & x64）、Windows（`.exe`，x64）、Linux（`.AppImage` / `.deb`，x64 & arm64）
- **零 Node 依赖单文件可执行包（Node 26 SEA）**：`lodynest-standalone-<ver>-{linux,darwin,win32}-{x64,arm64}.{tar.gz,zip}`（内置 `web-dist/`）
- **便携版 Server + 统一 CLI + Web SPA**：`lodynest-server-cli-<ver>.tar.gz` / `.zip`
- **多架构 Docker 镜像（`linux/amd64`、`linux/arm64`）**：

```bash
docker pull ghcr.io/noxsk/lodynest:latest
```

> **macOS 提示**：社区构建的桌面端未附带 Apple 商业公证签名。首次启动如遇系统拦截，可执行 `xattr -dr com.apple.quarantine /Applications/LodyNest.app` 解除隔离属性。

### 方式二：在公网 VPS 上启动自建云端中枢

```bash
# 1. 初始化私有 Root CA、多 SAN Leaf 证书、管理员账号与初始邀请码
lodynest server init --public-ip <你的公网IP> --port 8443

# 2. 启动单源 HTTPS 网关（同时托管 Streams、Blob Edge、预览代理与 Convex）
lodynest server start
```

浏览器访问 `https://<你的公网IP>:8443/bootstrap` 即可下载 Root CA（`.crt` 或 Apple `.mobileconfig`）完成信任配置，或直接复制终端输出的 `lodynest://v1?...` Bootstrap URI 连接 CLI 与桌面端。

### 方式三：连接开发机（本地无服务器 / 云端 / 无显示器 SSH）

```bash
# A. 无服务器本地模式（无需部署中枢，无显示器 SSH 机器同样适用）
lodynest cloud mode local
lodynest cloud daemon template --local --platform systemd --install

# B. 通过实时 TLS SPKI SHA-256 指纹绑定连接自建中枢（零 MITM，无需浏览器）
lodynest cloud connect "lodynest://v1?url=...&ca=..." --name my-vps

# 无显示器纯终端登录，或一键远程机器配对
lodynest cloud login --email you@example.local --password-stdin
# 或：lodynest cloud pair --token ln_pair_... --machine-name gpu-node-01

# 安装自动注入 NODE_EXTRA_CA_CERTS 与 LODY_DATA_DIR 的 systemd / launchd 守护进程
lodynest cloud daemon template --platform systemd --install
```

完整的自建架构说明、Tailscale / 私有 DERP 配置、Docker Compose 模板与源码构建方式请查看 **[`lodynest/README.md`](./lodynest/README.md)**。

## 仓库结构

### LodyNest 自建云端与客户端层

- [`lodynest/`](./lodynest/README.md) — 独立隔离的自建云端中枢、客户端、部署模板与上游契约守卫：
  - `lodynest/packages/pki` — 纯 Node X.509 v3 私有 CA/Leaf、SPKI 指纹绑定、Bootstrap URI 与 `.mobileconfig`
  - `lodynest/packages/runtime-env-shim` — Vite AST 重定向插件与 `/runtime-env.js` 生成器
  - `lodynest/packages/streams-gateway` — WAL `node:sqlite` Durable Streams、Ed25519 JWT 与 LSCE v2 / Content v0 E2EE 帧准入
  - `lodynest/packages/blob-edge` — 本地磁盘头像、会话图片、16 MiB 分片附件与 E2EE 密文块服务
  - `lodynest/packages/tailscale-bridge` — 防 SSRF `/preview-proxy`、`--verify-clients` 私有 DERP 辅助与动态 SAN 证书同步
  - `lodynest/packages/server` — 单源 HTTPS/WS 网关、Convex 鉴权桥接与托管运行时监管器
  - `lodynest/packages/cli` — 统一 `lodynest` CLI（`server`、`cloud`、无头/本地模式、守护进程模板与上游透传）
  - `lodynest/packages/convex-backend` — 完整 30/30 命名空间（176/176 函数）Convex 后端与 Better Auth HTTP 路由
  - `lodynest/apps/` — 原生融合 Web SPA（`@lodynest/web`）与多服务器 Electron 桌面端（`@lodynest/desktop`）
  - `lodynest/deploy/` 与 `lodynest/scripts/` — `systemd`、`launchd`、Docker 模板、SEA/发行打包脚本与上游防漂移守卫
- `.github/workflows/lodynest-ci.yml` 与 `.github/workflows/lodynest-release.yml` — 零冲突持续集成与全平台可运行产物发布流水线

### 上游 Lody 工作区（零修改保留）

- `apps/cli` — 连接机器并运行 Coding Agents
- `apps/electron` — Lody 桌面应用
- [`apps/mobile`](apps/mobile/README.md) — 原生 iOS 与 Android 客户端
- [`apps/mobile-capacitor`](apps/mobile-capacitor/README.md) — iOS 与 Android 的 Capacitor 云端客户端
- `packages/client-e2ee` — 浏览器与移动端共享的云端 E2EE 组合层
- `packages/components` — 工作空间共享 UI
- `packages/ui` — Base UI 基础组件与 StyleX 设计令牌
- `packages/platform` — 平台能力与集成
- `packages/shared` — 共享 Schema、协议与工具
- `packages/cloud-api` — 可选云端协议名称与 DTO 定义
- `packages/e2ee-core` — 端到端加密库（[中文导读](packages/e2ee-core/README.zh.md)）
- `packages/e2ee-client`、`packages/e2ee-machine-sharing`、`packages/e2ee-lab` — E2EE 宿主、机器共享策略与验证探针
- `packages/turn-diff-store`、`packages/loro-streams-rpc`、`packages/iroh-native` — 回合快照、Loro Streams RPC 与原生 iroh 传输
- `packages/acp-extension-{core,kimi,pi}` — ACP 扩展子模块
- `site-docs` — 官网、文档与博客
- [`skills`](skills/README.md) — 官方 Agent 技能子模块（`LodyAI/skills`）

上游开发指南请参考 [CONTRIBUTING.md](./CONTRIBUTING.md)。

## 原项目与致谢

- **[Lody (`LodyAI/Lody`)](https://github.com/LodyAI/Lody)**（[lody.ai](https://lody.ai)）— 本项目基于上游 Lody（当前同步基线为 `v0.113.1` / `9710afc1c`）在 [Apache License 2.0](./LICENSE) 许可下构建。衷心感谢 Lody 团队与所有上游贡献者倾力打造并开源了这套本地优先的 Coding Agent 工作空间、ACP 生态、多会话编排、Code Collab 协同与后量子 E2EE 架构，让社区能够基于开放协议构建完全自主掌控的自建云端体系。
- **[Loro](https://loro.dev/)** — 感谢 Loro 团队提供的 CRDT 与 Durable Streams 技术底座，支撑了 Lody 强大的协作状态同步能力。
- **[Innei 的 `lody-ios`](https://github.com/Innei/lody-ios)** — 保留上游移动端致谢：[`apps/mobile`](apps/mobile/README.md) 中的原生 iOS 客户端直接基于 [Innei](https://github.com/Innei) 的 `lody-ios` 构建，Android 端也复用了其具来源记录的 Loro/Flock 运行时快照。原有许可证、版权声明与更多致谢详见 [移动端来源与致谢](apps/mobile/README.md#credits-and-origins)。
