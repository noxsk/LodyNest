<p align="center">
    <a href="https://github.com/snwct/LodyNest/releases">
        <img src="https://img.shields.io/badge/Releases-Download-24292F?logo=github&logoColor=white"/>
    </a>
    <a href="https://github.com/snwct/LodyNest/releases">
        <img src="https://img.shields.io/badge/macOS-000000?logo=apple&logoColor=F0F0F0"/>
    </a>
    <a href="https://github.com/snwct/LodyNest/releases">
        <img src="https://custom-icon-badges.demolab.com/badge/Windows-0078D6?logo=windows11&logoColor=white"/>
    </a>
    <a href="https://github.com/snwct/LodyNest/releases">
        <img src="https://img.shields.io/badge/Linux-FCC624?logo=linux&logoColor=black"/>
    </a>
    <a href="https://github.com/snwct/LodyNest/pkgs/container/lodynest">
        <img src="https://img.shields.io/badge/Docker-GHCR-2496ED?logo=docker&logoColor=white"/>
    </a>
</p>

<p align="center">
  <a href="https://github.com/snwct/LodyNest">
    <picture>
      <img src="./lodynest/assets/icons/icon-mac.png" width="128"/>
    </picture>
  </a>
</p>
<h1 align="center">
  <a href="https://github.com/snwct/LodyNest">LodyNest</a>
</h1>
<p align="center">
  <a href="./README.md">English</a> | <b>简体中文</b>
</p>
<p align="center">
  <b>基于 <a href="https://github.com/LodyAI/Lody">Lody</a> 的自建云端服务端与配套客户端。</b>
</p>
<p align="center">
  <a href="https://github.com/snwct/LodyNest/releases"><b>下载安装</b></a>
  |
  <a href="./lodynest/docs/cli-install.zh-CN.md"><b>CLI 安装与 Mesh 指南</b></a>
  |
  <a href="./lodynest/README.md"><b>自建部署说明</b></a>
  |
  <a href="https://github.com/LodyAI/Lody"><b>原项目 (LodyAI/Lody)</b></a>
  |
  <a href="https://lody.ai/zh/docs/"><b>Lody 官方文档</b></a>
</p>

<p align="center">
  <img src="./site-docs/public/_docs-assets/lody-readme-hero.png" alt="在桌面端与多台机器间运行 Coding Agents" width="100%" />
</p>

[Lody](https://github.com/LodyAI/Lody)（[lody.ai](https://lody.ai)）是一个开源的 Coding Agent 协作工作空间，支持接入不同机器上的 Claude Code、Codex、Kimi、OpenCode 等 Agent。它的桌面端、CLI 和端到端加密协议都已开源，不过官方云端同步服务目前是闭源托管的。

**LodyNest** 基于 Lody 构建，在不修改上游业务源码的前提下，在独立的 [`lodynest/`](./lodynest/README.md) 目录中补上了一套可私有部署的同步服务端及配套客户端，方便在自己的 VPS 或内网机器上跑起多端同步。非常感谢 Lody 团队及各位贡献者开源了客户端、ACP 运行时与加密协议。

## 相比原项目新增的功能

### 单端口自建服务端，无需域名与外部数据库

可以直接部署在只有公网 IP 的普通 VPS 上，指定任意端口（例如 `https://203.0.113.10:8443`）即可运行，不需要准备域名或占用 80/443 端口。Web 界面、API、实时消息流和附件上传共用同一个端口，底层直接基于内置 SQLite 和本地磁盘存储，不用额外部署 Postgres、Redis 或 S3。

首次初始化时会自动生成私有 Root CA 和服务端证书。浏览器和手机可以访问 `/bootstrap` 下载证书（提供 `.crt` 与 iOS/macOS `.mobileconfig` 描述文件）；CLI 和桌面端则通过 `lodynest://` 连接串在 TLS 握手时校验证书公钥指纹，不依赖跳过证书校验。

### 完整的云端同步与端到端加密后端

补齐了上游客户端所需的云端接口，包括邀请码邮箱注册登录、工作区与会话同步、图片与大文件分片上传、Prompt 快捷方式及会话分享。

同时实现了 Lody 端到端加密（E2EE）所需的全部服务端能力：签名账本、密钥信箱、设备与机器配对、机器共享以及恢复保险库（支持恢复文件与口令恢复）。加密数据流在写入前会校验签名，磁盘只保存密文。

### 自建 Web 端、多服务器桌面端与本地模式切换

除保留上游原有的本地桌面端外，LodyNest 提供了可直接连接自建服务的 Web 端，以及支持多服务器切换的桌面端。桌面端启动后可直接使用本地无服务器模式，也可以随时在系统菜单（`Lody → Server`）或设置页（`Settings → About`）中添加、切换不同的自建服务器，各服务器的数据目录彼此独立。

### Mesh 组网（个人设备与团队协作）

桌面端和 CLI 内置基于 `8787` 端口的 Mesh 组网，可在保留现有本地工作区的前提下直接连接多台设备，不依赖外置数据库。

- **个人模式**：通过一次性配对链接（`lodynest://pair/v1`）或同局域网 8 位配对码连接自己的其他电脑和远程 Linux 服务器（支持 `--role headless-host` 仅作为任务执行节点接入）。
- **团队模式**：指定一台长期在线的设备作为团队中心，支持邀请成员、按工作区或单条会话共享访问权限（只读或允许运行 Agent，可选仅走中继以隐藏本机 IP），也可直接从个人模式切换为团队模式。详见 **[CLI 安装与 Mesh 组网指南](./lodynest/docs/cli-install.zh-CN.md#4-mesh-组网使用说明端口-8787)**。

### 无头 SSH 开发机接入与 Tailscale 远程预览

在没有桌面环境的远程 Linux 开发机或 GPU 服务器上，`lodynest` 会自动跳过浏览器弹窗，支持直接在终端完成账号登录（`lodynest cloud login`）或配对码接入（`lodynest cloud pair`），并可一键安装 `systemd` / `launchd` 后台服务。

如果服务端和开发机接入了同一个 Tailscale 网络，还可以通过内置预览代理转发开发机上的 Web 预览端口（替代 `cloudflared`），并在 Tailscale IP 变动时自动重签服务端证书，无需客户端重新配对。

### 保持上游源码干净，提供现成多平台安装包

所有新增实现都隔离在 [`lodynest/`](./lodynest/README.md) 中，上游原有的 `apps/` 和 `packages/` 未做改动，后续可以直接同步上游更新并通过脚本自动检查接口兼容性。仓库配置了独立的 GitHub Actions 构建流程，提供打包好的桌面端安装包、免装 Node 的单文件可执行程序（SEA）以及多架构 Docker 镜像。

## 安装与快速上手

可在 **[GitHub Releases](https://github.com/snwct/LodyNest/releases)** 下载编译好的各平台文件：

- **桌面端安装包**：支持 macOS（`.dmg` / `.zip`，arm64 & x64）、Windows（`.exe`，x64）、Linux（`.AppImage` / `.deb`，x64 & arm64），同时提供支持多服务器的 `LodyNest` 版与原版纯本地 `LodyOSS` 版
- **单文件版服务端与 CLI（`lodynest-standalone-*`）**：内置 Web 前端静态资源，无需宿主机安装 Node 即可直接运行
- **便携压缩包（`lodynest-server-cli-*`）**：适合已有 Node 环境的服务器或开发机
- **Docker 镜像（`linux/amd64`、`linux/arm64`）**：`docker pull ghcr.io/snwct/lodynest:latest`

> macOS 桌面包未使用 Apple 开发者证书公证，首次打开若提示已损坏或无法验证，可执行 `xattr -dr com.apple.quarantine /Applications/LodyNest.app` 解除隔离标记。

### Debian / Ubuntu 安装 CLI

```bash
# 安装到当前用户目录（~/.local/bin/lodynest，无需 sudo 与 Node.js）
curl -fsSL https://raw.githubusercontent.com/snwct/LodyNest/main/lodynest/scripts/install.sh | bash

# 或安装到系统目录（/usr/local/bin/lodynest）
curl -fsSL https://raw.githubusercontent.com/snwct/LodyNest/main/lodynest/scripts/install.sh | sudo bash
```

脚本参数、其他系统手动安装、`systemd` 后台服务以及 `lodynest mesh` / `lodynest team` 命令说明，见 **[CLI 安装与 Mesh 组网指南](./lodynest/docs/cli-install.zh-CN.md)**（[English](./lodynest/docs/cli-install.md)）。

### 1. 启动自建服务端

```bash
# 生成证书、管理员账号与初始邀请码
lodynest server init --public-ip <你的公网IP> --port 8443

# 启动 HTTPS 网关、消息流、附件存储与 Convex 后端
lodynest server start
```

启动后浏览器打开 `https://<你的公网IP>:8443/bootstrap` 可下载根证书，或复制终端打印的 `lodynest://v1?...` 连接串用于 CLI 和桌面端。

### 2. 连接开发机（或仅在本地使用）

```bash
# 连接自建服务器（握手时自动校验证书公钥指纹）
lodynest cloud connect "lodynest://v1?url=...&ca=..." --name my-vps

# 终端直接登录，或用配对码接入无头 SSH 机器
lodynest cloud login --email you@example.local --password-stdin
# 或：lodynest cloud pair --token ln_pair_... --machine-name dev-box

# 安装开机自启服务（支持 systemd 与 launchd）
lodynest cloud daemon template --platform systemd --install
```

如果暂时不需要连接服务端，执行 `lodynest cloud mode local`（或在单条命令前加 `--local`）即可按纯本地模式使用。

CLI 安装与 Mesh 组网（`8787` 端口）请参考 **[CLI 安装与 Mesh 组网指南](./lodynest/docs/cli-install.zh-CN.md)**；Tailscale 预览转发、私有 DERP 配置、Docker Compose 以及从源码编译说明请参考 **[`lodynest/README.md`](./lodynest/README.md)**。

## 目录结构

- [`lodynest/`](./lodynest/README.md) — 自建服务端、私有 PKI、SQLite 消息流与附件存储、Convex 后端、Tailscale 代理、Web 与多服务器桌面端、统一 `lodynest` CLI
- `.github/workflows/lodynest-*.yml` — 兼容性检查与多平台自动构建发布工作流
- `apps/cli` — 上游 CLI 与守护进程，负责连接机器并运行 Coding Agents
- `apps/electron` — 上游 Lody 桌面端源码
- [`apps/mobile`](apps/mobile/README.md) 与 [`apps/mobile-capacitor`](apps/mobile-capacitor/README.md) — 上游移动端源码
- `packages/*` — 上游共享 UI、协议定义、Loro Streams RPC 与端到端加密库（[中文导读](packages/e2ee-core/README.zh.md)）
- `site-docs` 与 [`skills`](skills/README.md) — 上游文档与官方 Agent 技能子模块

参与上游代码开发可参考 [CONTRIBUTING.md](./CONTRIBUTING.md)。

## 致谢

- **[Lody (`LodyAI/Lody`)](https://github.com/LodyAI/Lody)**（[lody.ai](https://lody.ai)）— 本仓库所基于的上游开源项目，采用 [Apache-2.0](./LICENSE) 许可证。感谢 Lody 团队及所有上游贡献者的出色工作与开源分享。
- **[Loro](https://loro.dev/)** — 提供底层 CRDT 与 Durable Streams 同步能力。
- **[Innei 的 `lody-ios`](https://github.com/Innei/lody-ios)** — 上游原生移动端（[`apps/mobile`](apps/mobile/README.md)）的基础来源，相关版权说明与致谢保留在 [移动端来源与致谢](apps/mobile/README.md#credits-and-origins)。
