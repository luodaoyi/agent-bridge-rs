<p align="center">
  <img src="./images/logo.svg" width="112" height="112" alt="agent-bridge logo" />
</p>

<h1 align="center">agent-bridge</h1>

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="./images/banner-dark.svg" />
    <source media="(prefers-color-scheme: light)" srcset="./images/banner-light.svg" />
    <img src="./images/banner-light.svg" width="620" alt="One Local Rust PTY Runtime · Every Agent in Sync" />
  </picture>
</p>

<p align="center">
  <strong>单机原生 Rust PTY 运行时 · 打通 2×3 有界监督者 / 执行器调度矩阵<br />
  在 <code>Antigravity</code> 或 <code>Codex</code> 中原生调度 <code>Codex</code> / <code>Grok</code> / <code>Pi</code>，自带实时 WebUI 与桌面接管终端</strong>
</p>

<p align="center">
  <a href="README.md">English</a> | <strong>简体中文</strong>
  &nbsp;&nbsp;·&nbsp;&nbsp;
  <a href="#-30-秒极速上手">极速上手</a> ·
  <a href="#%EF%B8%8F-github-同类项目横向对比高星--低星">竞品对比</a> ·
  <a href="#-系统架构与-23-调度矩阵">系统架构</a> ·
  <a href="#%EF%B8%8F-webui-与原生终端预览">界面预览</a> ·
  <a href="#-常见问题-faq">常见问题</a> ·
  <a href="https://github.com/luodaoyi/agent-bridge-rs/discussions">社区论坛</a> ·
  <a href="https://luodaoyi.github.io/agent-bridge-rs/">官方网站</a>
</p>

<p align="center">
  <a href="https://luodaoyi.github.io/agent-bridge-rs/"><img alt="Website" src="https://img.shields.io/badge/官方网站-luodaoyi.github.io%2Fagent--bridge--rs-0284c7?logo=googlechrome&logoColor=white" /></a>
  <a href="https://github.com/luodaoyi/agent-bridge-rs/actions/workflows/ci.yml?query=branch%3Amain"><img alt="Build" src="https://img.shields.io/github/actions/workflow/status/luodaoyi/agent-bridge-rs/ci.yml?branch=main&label=build&logo=githubactions&logoColor=white" /></a>
  <a href="https://github.com/luodaoyi/agent-bridge-rs/actions/workflows/release.yml"><img alt="Release Workflow" src="https://img.shields.io/github/actions/workflow/status/luodaoyi/agent-bridge-rs/release.yml?label=release&logo=githubactions&logoColor=white" /></a>
  <a href="https://github.com/luodaoyi/agent-bridge-rs/releases/latest"><img alt="Latest Release" src="https://img.shields.io/github/v/release/luodaoyi/agent-bridge-rs?display_name=tag&sort=semver&color=blue" /></a>
  <a href="https://github.com/luodaoyi/agent-bridge-rs/releases"><img alt="Release Downloads" src="https://img.shields.io/github/downloads/luodaoyi/agent-bridge-rs/total?label=downloads&color=success" /></a>
  <a href="https://github.com/luodaoyi/agent-bridge-rs/stargazers"><img alt="Stars" src="https://img.shields.io/github/stars/luodaoyi/agent-bridge-rs?style=flat" /></a>
  <a href="https://github.com/luodaoyi/agent-bridge-rs/discussions"><img alt="社区论坛" src="https://img.shields.io/github/discussions/luodaoyi/agent-bridge-rs?label=%E7%A4%BE%E5%8C%BA%E8%AE%BA%E5%9D%9B&color=8b5cf6" /></a>
  <a href="https://github.com/luodaoyi/agent-bridge-rs/blob/main/LICENSE"><img alt="License" src="https://img.shields.io/github/license/luodaoyi/agent-bridge-rs?color=informational" /></a>
</p>

<p align="center">
  <img alt="Rust 2024" src="https://img.shields.io/badge/Rust-2024%20单二进制-orange?logo=rust&logoColor=white" />
  <img alt="Platforms" src="https://img.shields.io/badge/全平台-Win%20%7C%20macOS%20%7C%20Linux%20(x64%2Farm64)-lightgrey" />
  <img alt="Matrix" src="https://img.shields.io/badge/调度矩阵-AGY%20%2F%20Codex%20%E2%86%92%20Codex%20%7C%20Grok%20%7C%20Pi-6366f1" />
  <img alt="WebUI" src="https://img.shields.io/badge/WebUI-xterm.js%20%2B%2015%20国语言%20(RTL)-10b981" />
  <img alt="GUI" src="https://img.shields.io/badge/桌面接管端-eframe%20%2F%20egui-f59e0b" />
</p>

> [!NOTE]
> `agent-bridge` 是 100% 本地优先运行时：零云端中继、零凭证抽取、零遥测上报，仅通过独立 IPC（`agent-bridge-runtime-v1-*`）与本地回环端口（`127.0.0.1:47654`）调用你本机已登录的官方 CLI（`codex` / `grok` / `pi`）。安全边界与更新记录见 [SECURITY.md](SECURITY.md) 与 [CHANGELOG.md](CHANGELOG.md)。

---

## ⚡ 30 秒极速上手

> **前置条件**：确认本机已安装并登录至少一个执行器 CLI（`codex --version`、`grok --version` 或 `pi --version`）。`agent-bridge` 仅按需调用 `pi`，绝不读写 `~/.pi/`。

> [!TIP]
> **一行命令完成安装、部署与体检：**
> ```bash
> pnpm add -g agent-bridge-rs@latest && agent-bridge install && agent-bridge doctor --worker all
> ```
> **也可以直接对 Antigravity / Codex 发送这句话让 AI 自动帮你装好：**
> ```text
> 请帮我全局安装 agent-bridge-rs@latest，执行 agent-bridge install 完成双宿主部署，并运行 agent-bridge doctor --worker all 体检。
> ```

<details>
<summary>使用 <code>npm</code> / 源码编译安装，以及 <code>agent-bridge install</code> 部署清单</summary>

**`npm` 安装或 Rust 源码构建：**
```bash
# npm
npm install -g @asural/agent-bridge@latest

# 或源码构建（Rust 2024）
cargo build --release
```

**`agent-bridge install` 无损部署内容：**
- **单份全局二进制**：`~/.agent-bridge/bin/agent-bridge`（或 `AGENT_BRIDGE_HOME/bin/`）—— 供所有 AGY 与 Codex 会话共享
- **Codex Skill**：`~/.agents/skills/agent-bridge/`（`SKILL.md`、`agents/openai.yaml`）
- **Antigravity (AGY) 原生插件**：`~/.gemini/config/plugins/agent-bridge/`（`plugin.json`、`skills/codex-worker/SKILL.md`、`skills/grok-worker/SKILL.md`、`skills/pi-worker/SKILL.md`）
- **Lifecycle Hooks**：
  - **Grok**：写入 `~/.grok/hooks/agent-bridge.json`（14 类生命周期事件；检测到旧版 `grok-bridge.json` 仅提醒手动清理）
  - **Codex**：**无损合并**进 `~/.codex/hooks.json`（8 类生命周期事件；完整保留用户已有第三方 Hook，如 `rtk hook codex`）
  - **Pi Agent**：在 `agent-bridge` 私有运行目录生成会话级 `-e` 扩展桥接事件，绝不写入 `~/.pi/`

</details>

---

## ⚔️ GitHub 同类项目横向对比（高星 → 低星）

将 `luodaoyi/agent-bridge-rs` 与 GitHub 上同赛道的 **Codex / Antigravity 桥接插件、MCP Server 与多 Agent 编排器** 按**星标从高到低**客观对比（2026 年 12 月快照）：

| 项目 | ★ Star | 技术栈 / 运行形态 | 调度范围 | 执行模型 | 实时 WebUI / 接管 | 原生桌面 GUI | Windows 深度适配 |
| --- | :---: | --- | --- | --- | :---: | :---: | --- |
| [`openai/codex-plugin-cc`](https://github.com/openai/codex-plugin-cc) | ~35.8k | JavaScript (Node) | 仅 `Claude Code → Codex` | 单次任务 / Job 执行 | ❌ | ❌ | 常规 Node 子进程 |
| [`SeemSeam/claude_codex_bridge`](https://github.com/SeemSeam/claude_codex_bridge) | ~3.6k | Python | 多 CLI 工作区 | `tmux` / CLI 分窗 | ❌（仅终端分窗） | ❌ | 依赖 `tmux` / WSL |
| [`raysonmeng/agent-bridge`](https://github.com/raysonmeng/agent-bridge) | ~444 | TypeScript (Node) | 仅 `Claude Code ↔ Codex` | MCP / CLI 桥接 | ❌ | ❌ | 常规 Node 子进程 |
| [`lbc9168/antigravity-codex-worker`](https://github.com/lbc9168/antigravity-codex-worker) | ~194 | PowerShell | 仅 `AGY → Codex` | 脚本封装 `codex exec` | ❌ | ❌ | PowerShell 封装 |
| [`poliucode/antigravity-codex-mcp`](https://github.com/poliucode/antigravity-codex-mcp) | ~104 | Python | 仅 `AGY → Codex` | MCP Server | MCP App 卡片 | ❌ | Python 子进程 |
| [`Lyl101010/antigravity-codex-monitor`](https://github.com/Lyl101010/antigravity-codex-monitor) | ~90 | Python | `AGY → Codex / DSH` | MCP App 侧栏面板 | MCP App 面板 | ❌ | Python 子进程 |
| **🔥 [`luodaoyi/agent-bridge-rs`](https://github.com/luodaoyi/agent-bridge-rs)（本仓库）** | **~66** | **单 Rust 原生二进制** | **2×3 矩阵（`AGY/Codex → Codex/Grok/Pi`）** | **持久化交互式 PTY 守护进程** | **✅ Tabler + xterm.js（15 语言 + RTL，一键键盘接管）** | **✅ `egui` 终端 + 配置 TUI** | **✅ ConPTY + Job Object + `WinSta0\Default` + `--no-daemon` + `PasteBurst`** |
| [`agy-codex/antigravity-codex`](https://github.com/agy-codex/antigravity-codex) | ~55 | Shell / PowerShell | 仅 `AGY → Codex` | `codex exec` / `resume` / `fork` | 侧栏交互卡片 | ❌ | Shell / PowerShell |
| [`vacuityv/codex-plugin-antigravity`](https://github.com/vacuityv/codex-plugin-antigravity) | ~38 | JavaScript (Node) | 仅 `AGY → Codex` | Review / 任务委派 | ❌ | ❌ | 常规 Node 子进程 |

### 为什么选择 `agent-bridge`？

| 核心优势 | 同类方案常见短板 | `agent-bridge` 的工程解法 |
| --- | --- | --- |
| **零依赖原生单二进制** | 需要配 Python 虚拟环境、Node 常驻服务、`tmux` 或 WSL | **单一 Rust 二进制**覆盖 6 大平台（`win32`/`linux`/`darwin` × `x64`/`arm64`），WebUI 通过 `include_bytes!` 内嵌 |
| **真·持久化交互式 PTY** | 仅跑一次性 `codex exec`，运行中难以实时旁观与人工插手 | 守护进程托管**持久化 PTY 会话**，支持 WebSocket 实时推流、WebUI 一键键盘接管与 `egui` 原生弹窗，关窗不杀后台 |
| **2×3 双宿主多执行器矩阵** | 多数只支持单一方向（如只做 `AGY → Codex`） | 同时支持 **Antigravity** 与 **Codex** 作为监督者，按需派发 **Codex**、**Grok Build** 与 **Pi Agent** |
| **实战级 Windows 排雷** | 在 AGY `exebox-*` 桌面下 `-1073741502` 崩溃、`.cmd` 乱码或 `PasteBurst` 吞回车 | 内置 `WinSta0\Default` 桌面归位、`--no-daemon` 防护、`.cmd` 解包直启 `node.exe`、`200ms` 粘贴提交防吞及 Job Object 进程树清理 |

---

## 🧩 系统架构与 2×3 调度矩阵

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="./images/architecture-dark.svg" />
    <source media="(prefers-color-scheme: light)" srcset="./images/architecture-light.svg" />
    <img src="./images/architecture-light.svg" width="840" alt="agent-bridge 系统架构图" />
  </picture>
</p>

| 调度链路 | 监督者职责（规划与验收） | 执行器职责（编码与自测） | 隔离与配置洁癖 |
| --- | --- | --- | --- |
| **AGY → Codex** | Antigravity 负责方案规划、Diff 审计与对抗式打回 | `codex` 在独立 Worktree 改代码并跑测试 | 无损合并 `~/.codex/hooks.json` |
| **AGY → Grok** | Antigravity 负责规划与挑战 | `grok` 执行具体实现任务 | 14 类 Hook 独立写入 `~/.grok/hooks/agent-bridge.json` |
| **AGY → Pi** | Antigravity 负责规划与挑战 | `pi` 执行实现任务 | 仅调用模式，私有目录注入 `-e` 扩展，零改动 `~/.pi/` |
| **Codex → Grok** | `codex` 负责规划与终验 | `grok` 执行具体实现 | 共享 `CODEX_THREAD_ID` 租约与 `close-client` 清理 |
| **Codex → Pi** | `codex` 负责规划与终验 | `pi` 执行实现任务 | 仅调用模式，支持透传 `--model provider/id[:thinking]` |

---

## 🖥️ WebUI 与原生终端预览

内置基于 **Tabler + xterm.js** 的本地控制台（`http://127.0.0.1:47654`），通过同源 WebSocket（`ws://127.0.0.1:47654/api/events`）毫秒级推送终端输出与 Hook 状态；同时提供 `eframe`/`egui` 原生桌面接管终端（`agent-bridge terminal --session <id>`）与交互式配置 TUI（无参数运行 `agent-bridge`）。

<table>
  <tr>
    <td width="50%" align="center">
      <strong>🌙 深色主题（简体中文）</strong><br /><br />
      <img src="images/dark.jpg" alt="agent-bridge WebUI 深色主题（简体中文）" />
    </td>
    <td width="50%" align="center">
      <strong>☀️ 浅色主题（简体中文）</strong><br /><br />
      <img src="images/light.jpg" alt="agent-bridge WebUI 浅色主题（简体中文）" />
    </td>
  </tr>
</table>

- **零跳动双宿主分组与 Tab 切换**：按在线监督者（`AGY` / `Codex`）归组展示持久化子代理（`Codex` / `Grok` / `Pi`），创建顺序严格稳定、元数据区固定 7 槽位网格，高频 Hook 刷新绝不抖动。
- **实时只读流 + 一键安全接管**：默认以只读实时模式还原彩色 ANSI 输出，点击顶栏**键盘输入**开关即可交互接管；关闭网页或 `egui` 桌面窗仅分离视图，绝不终止后台 Worker。
- **全链路 Hook 与租约遥测**：直观呈现会话 ID、PID、工作目录、监督者在线租约状态及最新 Hook 事件（`session_start`、`user_prompt_submit`、`pre_tool_use`、`post_tool_use`、`stop` 等），支持单会话或整组一键清理。
- **自适应主题与 15 国语言**：支持自动 / 浅色 / 深色主题与 15 种语言界面（含阿拉伯语 RTL 布局）。

---

## ✨ 核心工程特性

- **单机轻量 PTY 运行时（Win / macOS / Linux）**：单守护进程托管全部 Subagent（`agent-bridge-runtime-v1-*` 命名管道 / Unix Socket），无 Python 服务或云端依赖。
- **Windows 沙盒与终端深度加固**：自动应对 `WinSta0\exebox-*` 隔离桌面引发的 `-1073741502`（`STATUS_DLL_INIT_FAILED`）、自动附带 `codex --no-daemon`、`.cmd` 包装脚本直接解包为 `node.exe` 启动、Codex `PasteBurst` 粘贴后延迟 `200ms` 提交回车，以及 Job Object 进程树全量兜底清理。
- **原生桌面接管终端 + 交互式配置 TUI**：`agent-bridge terminal --session <id>` 打开硬件加速 `eframe`/`egui` 窗口（`Consolas` + 中文字体回退链）；终端无参数运行 `agent-bridge` 即进入字符图形菜单完成安装、体检与服务端控制。
- **双宿主无损部署与 Hook 合并**：`agent-bridge install` 仅在 `~/.agent-bridge/bin/` 部署单份全局二进制，分发轻量化 Codex Skill 与 Antigravity 原生插件清单，并**无损合并** `~/.codex/hooks.json`（保留 `rtk hook codex` 等已有 Hook）。
- **双通道高可靠 Hook 投递**：`agent-bridge __hook` 优先走本地 IPC，在受限环境自动回退至带 `X-Agent-Bridge-Hook-Token` 校验的回环 HTTP 接口（`POST /api/hooks`），并支持基于规范化 `cwd` 的延迟会话绑定。
- **宿主租约、停滞超时与孤儿清理**：内置宿主心跳租约（默认 `600s`）与孤儿宽限期（默认 `1800s`），`wait` 默认采用 `300s` 基于进展的停滞超时（支持 `--no-timeout`），并提供 `close-client` 一键销毁当前对话派生的全部子进程。

---

## 📖 常用命令与环境变量

`create` 与创建态 `terminal` 必须显式指定 `--worker grok|codex|pi`：

```bash
# 1. 派发子代理（AGY -> Codex 的 --always-approve 默认映射为 -s workspace-write -a never）
agent-bridge create --worker codex --cwd /path/to/worktree --owner "任务标题" --prompt "Objective: ..." --always-approve
agent-bridge create --worker grok  --cwd /path/to/repo     --owner "任务标题" --prompt "Objective: ..." --always-approve
agent-bridge create --worker pi    --cwd /path/to/repo     --owner "任务标题" --prompt "Objective: ..." --always-approve [--model provider/id[:thinking]]

# 2. 等待空闲（默认 300s 停滞超时，也可用 --no-timeout）、增量读取、打回与清理
agent-bridge wait --session <id> --for tui-idle
agent-bridge read --session <id> --cursor 0 --limit 4096 --wait-ms 5000
agent-bridge send --session <id> --text "Challenge round 1: ..."
agent-bridge close --session <id>
agent-bridge close-client   # 一键关闭当前宿主对话（CODEX_THREAD_ID / ANTIGRAVITY_CONVERSATION_ID）派生的全部子进程

# 3. 打开 WebUI 看板、原生接管终端与诊断体检
agent-bridge server ui     # http://127.0.0.1:47654
agent-bridge terminal --session <id>
agent-bridge doctor --worker all
agent-bridge doctor --worker pi
```

<details>
<summary>主要环境变量一览表</summary>

| 变量 | 说明 |
| --- | --- |
| `CODEX_BIN` / `GROK_BIN` / `PI_BIN` | 覆盖默认执行器可执行文件路径 |
| `AGENT_BRIDGE_WEB_ADDR` | WebUI 与 Hook 回环监听地址（默认 `127.0.0.1:47654`） |
| `AGENT_BRIDGE_ALLOWED_ROOTS` | 限制允许的 `--cwd` 根目录列表 |
| `AGENT_BRIDGE_CLIENT_LEASE_SECONDS` | 宿主租约超时秒数（默认 `600`） |
| `AGENT_BRIDGE_ORPHAN_GRACE_SECONDS` | 空闲孤儿宽限期秒数（默认 `1800`） |
| `AGENT_BRIDGE_CJK_FONT` / `AGENT_BRIDGE_CJK_FONT_INDEX` | 覆盖 `egui` 中文字体回退路径 |
| `AGENT_BRIDGE_DISABLE_UPDATE_CHECK` | 禁用 GitHub Release 更新检查 |

</details>

---

## ❓ 常见问题 (FAQ)

<details>
<summary><strong>Q1：为什么采用持久化 Rust PTY 守护进程，而不是一次性 <code>codex exec</code> 或普通 MCP？</strong></summary>

一次性 `codex exec` 每轮结束后进程即销毁，无法保留完整交互式 TUI 状态，也不方便中途人工接管。`agent-bridge` 在单机 Rust PTY 守护进程内维持活会话，既能让主 Agent 多轮 `send` 打回返修，又能随时通过 WebUI 或 `egui` 桌面终端实时查看并插手干预，且零 Node/Python 运行时开销。
</details>

<details>
<summary><strong>Q2：运行 <code>agent-bridge install</code> 会覆盖我现有的 Codex 或 Pi 配置吗？</strong></summary>

不会。`agent-bridge install` 对 `~/.codex/hooks.json` 执行**无损合并**（保留 `rtk hook codex` 等第三方 Hook）；检测到旧版 `~/.grok/hooks/grok-bridge.json` 仅打印提醒而不会擅自删除；对 Pi Agent 则完全走私有运行目录生成的会话级 `-e` 扩展，绝不读写 `~/.pi/`。
</details>

<details>
<summary><strong>Q3：关闭 WebUI 网页或 <code>egui</code> 桌面终端窗口会杀死后台 Worker 吗？</strong></summary>

不会。WebUI（`127.0.0.1:47654`）与 `agent-bridge terminal --session <id>` 都是可分离的视图客户端，关闭窗口只会断开视图连接，后台 Worker 会继续运行；需要结束任务时使用 `close`、`close-client` 或 WebUI 上的关闭按钮即可。
</details>

<details>
<summary><strong>Q4：为什么其他脚本在 Windows Antigravity 里常报 <code>-1073741502</code>，<code>agent-bridge</code> 却能稳跑？</strong></summary>

Antigravity 的工具 shell 运行在受限桌面 `WinSta0\exebox-*` 上，会导致 Codex `mxc` 沙盒加载 `user32.dll` 失败（`STATUS_DLL_INIT_FAILED` / `-1073741502`）。`agent-bridge` 在拉起守护进程与子进程时自动重置 `lpDesktop = "WinSta0\\Default"` 并按需注入 `--no-daemon`，从根因上规避该崩溃。
</details>

<details>
<summary><strong>Q5：是否存在遥测上报、Token 抽取或封号风险？</strong></summary>

零遥测、零凭证抽取。`agent-bridge` 仅通过标准本地 PTY 调用你本机已登录的官方 `codex`、`grok` 与 `pi` CLI，所有 HTTP 与 IPC 接口均严格绑定在本地回环与当前用户权限下，不产生任何第三方转发请求。
</details>

---

## 📚 相关文档

- [docs/installation.md](docs/installation.md) — 单份全局安装、常驻 Runtime 与无损卸载指南
- [docs/usage.md](docs/usage.md) — 日常调度闭环、300s 停滞超时与 `--no-timeout`、诊断排查
- [docs/migration-v1.md](docs/migration-v1.md) — 从 `0.10.x` 平滑升级至 `0.11.0+` 迁移指南
- [AGENTS.md](AGENTS.md) — 仓库唯一权威 AI Agent 与贡献者入口
- [docs/subsystems/README.md](docs/subsystems/README.md) — 子系统参考卡总索引
- [LESSONS.md](LESSONS.md) — 线上踩坑复盘与自动化守卫规则
- [CHANGELOG.md](CHANGELOG.md) — 版本变更记录
- [SECURITY.md](SECURITY.md) — 安全边界与漏洞反馈说明
- [LICENSE](LICENSE) — MIT 开源协议
