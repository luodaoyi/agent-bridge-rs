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
  <strong>单机原生 Rust 运行时 · 两个宿主与五个核心 Worker（v0.14.0）<br />
  在 <code>Antigravity</code> 或 <code>Codex</code> 中调度 <code>Codex</code>、<code>Pi</code>、<code>OpenCode</code>、<code>AGY</code> 和 <code>DSH</code>，自带实时 WebUI 与原生桌面接管终端</strong>
</p>

<p align="center">
  <a href="README.md">English</a> | <strong>简体中文</strong>
  &nbsp;&nbsp;·&nbsp;&nbsp;
  <a href="#-30-秒极速上手">极速上手</a> ·
  <a href="#%EF%B8%8F-github-同类项目横向对比高星--低星">竞品对比</a> ·
  <a href="#-系统架构与调度矩阵">系统架构</a> ·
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
  <img alt="Matrix" src="https://img.shields.io/badge/调度矩阵-AGY%20%2F%20Codex%20%E2%86%92%20Codex%20%7C%20Pi%20%7C%20OpenCode%20%7C%20AGY%20%7C%20DSH-6366f1" />
  <img alt="WebUI" src="https://img.shields.io/badge/WebUI-xterm.js%20%2B%2015%20国语言%20(RTL)-10b981" />
  <img alt="GUI" src="https://img.shields.io/badge/桌面接管端-eframe%20%2F%20egui-f59e0b" />
</p>

> [!NOTE]
> `agent-bridge` 是 100% 本地优先运行时：零云端中继、零凭证抽取、零遥测上报，仅通过独立 IPC（`agent-bridge-runtime-v1-*`）与本地回环端口（`127.0.0.1:47654`）调用你本机已登录的官方 CLI（`codex` / `pi` / `opencode` / `agy` / `dsh`）。安全边界与更新记录见 [SECURITY.md](SECURITY.md) 与 [CHANGELOG.md](CHANGELOG.md)。

---

## ⚡ 30 秒极速上手

> **前置条件**：确认本机已安装并登录至少一个执行器 CLI（`codex --version`、`pi --version`、`opencode --version`、`agy --version` 或 `dsh --version`）。`agent-bridge` 仅按需调用 `pi`，绝不读写 `~/.pi/`。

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

# 或源码构建（Rust 2024；先构建内嵌 WebUI）
cd webui && npm ci && npm run build && cd ..
cargo build --release --locked
```

**`agent-bridge install` 无损部署内容：**
- **单份全局二进制**：`~/.agent-bridge/bin/agent-bridge`（或 `AGENT_BRIDGE_HOME/bin/`）—— 供所有 AGY 与 Codex 会话共享
- **Codex Skill**：`~/.agents/skills/agent-bridge/`（`SKILL.md`、`agents/openai.yaml`）
- **Antigravity (AGY) 原生插件**：`~/.gemini/config/plugins/agent-bridge/`（`plugin.json`、`skills/{codex,pi}-worker/SKILL.md`）
- **Lifecycle Hooks**：
  - **Codex**：**无损合并**进 `~/.codex/hooks.json`（8 类生命周期事件；完整保留用户已有第三方 Hook，如 `rtk hook codex`）
  - **Pi Agent**：在 `agent-bridge` 私有运行目录生成会话级 `-e` 扩展桥接事件，绝不读写 `~/.pi/`
- **Headless Worker**：OpenCode、AGY 和 DSH 按次运行并提供 JSON/JSONL 结果，不安装 Worker Hooks
- **遗留文件提醒**：`~/.grok/hooks/grok-bridge.json` 只告警，绝不自动删除或修改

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
| **🔥 [`luodaoyi/agent-bridge-rs`](https://github.com/luodaoyi/agent-bridge-rs)（本仓库）** | **~66** | **单 Rust 原生二进制** | **双宿主、五个核心 Worker（见准入矩阵）** | **持久化 PTY + Headless JSON/JSONL 守护进程** | **✅ Tabler + xterm.js（15 语言 + RTL，键鼠开关（需点击终端激活））** | **✅ `egui` 终端 + 配置 TUI** | **✅ ConPTY + Job Object + `WinSta0\Default` + `--no-daemon` + `PasteBurst`** |
| [`agy-codex/antigravity-codex`](https://github.com/agy-codex/antigravity-codex) | ~55 | Shell / PowerShell | 仅 `AGY → Codex` | `codex exec` / `resume` / `fork` | 侧栏交互卡片 | ❌ | Shell / PowerShell |
| [`vacuityv/codex-plugin-antigravity`](https://github.com/vacuityv/codex-plugin-antigravity) | ~38 | JavaScript (Node) | 仅 `AGY → Codex` | Review / 任务委派 | ❌ | ❌ | 常规 Node 子进程 |

### 为什么选择 `agent-bridge`？

| 核心优势 | 同类方案常见短板 | `agent-bridge` 的工程解法 |
| --- | --- | --- |
| **零依赖原生单二进制** | 需要配 Python 虚拟环境、Node 常驻服务、`tmux` 或 WSL | **单一 Rust 二进制**覆盖 6 大平台（`win32`/`linux`/`darwin` × `x64`/`arm64`），WebUI 通过 `include_bytes!` 内嵌 |
| **真·持久化交互式 PTY** | 仅跑一次性 `codex exec`，运行中难以实时旁观与人工插手 | 守护进程托管**持久化 PTY 会话**，支持 WebSocket 实时推流、WebUI 键鼠开关（需点击终端激活）与 `egui` 原生弹窗，关窗不杀后台 |
| **双宿主多 Worker 矩阵** | 多数只支持单一方向（如只做 `AGY → Codex`） | 同时支持 **Antigravity** 与 **Codex** 作为监督者，按下方准入矩阵派发五个核心 Worker |
| **实战级 Windows 排雷** | 在 AGY `exebox-*` 桌面下 `-1073741502` 崩溃、`.cmd` 乱码或 `PasteBurst` 吞回车 | 内置 `WinSta0\Default` 桌面归位、`--no-daemon` 防护、`.cmd` 解包直启原生 `.exe`、Node 或 Electron `app.asar` 入口、`200ms` 粘贴提交防吞及 Job Object 进程树清理 |

---

## 🧩 系统架构与调度矩阵

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="./images/architecture-dark.svg" />
    <source media="(prefers-color-scheme: light)" srcset="./images/architecture-light.svg" />
    <img src="./images/architecture-light.svg" width="840" alt="agent-bridge 系统架构图" />
  </picture>
</p>

| 调度链路 | 监督者职责（规划与验收） | Worker 职责（编码与自测） | 隔离与配置边界 |
| --- | --- | --- | --- |
| **AGY → Codex** | Antigravity 负责方案规划、Diff 审计与对抗式挑战 | `codex` 在独立 Worktree 编码并测试 | 无损合并 `~/.codex/hooks.json` |
| **AGY → Pi** | Antigravity 负责规划与挑战 | `pi` 执行实现任务 | 仅调用模式，私有 `-e` 扩展，零读写 `~/.pi/` |
| **Codex → OpenCode** | `codex` 负责规划与审查 | `opencode` 执行单次 headless 任务 | 独立服务与结构化 JSONL 结果 |
| **Codex → AGY** | `codex` 负责规划与审查 | `agy` 执行单次 headless 任务 | 会话级设置、结构化 JSON 结果，可选模型与档位 |
| **Codex → Pi** | `codex` 负责规划与审查 | `pi` 执行实现任务 | 仅调用模式，可选 `--model provider/id[:thinking]` |
| **AGY → DSH** | Antigravity 负责规划与审查 | `dsh` 执行单次 headless 任务 | Headless profile、UTF-8 stdin、严格验证 JSONL final |
| **Codex → DSH** | `codex` 负责规划与审查 | `dsh` 执行单次 headless 任务 | 与 AGY → DSH 相同的 profile 和结果契约 |

五个核心 Worker 为 Codex、Pi、OpenCode、AGY 和 DSH（DeepSeek Harness）。
OpenCode 和 AGY 必须由已识别的 Codex 宿主调用；DSH 接受已识别的 AGY 和 Codex 宿主，
拒绝无标记调用。Codex 宿主不能启动 Codex Worker。
无标记 / `unknown` 客户端仅保留手工 Codex/Pi 调用兼容性，不是第三个受支持宿主。
宿主标签是客户端声明，不是身份认证，也不授予额外权限。

Codex 与 Pi 使用交互 PTY。OpenCode、AGY 和 DSH 必须提供非空提示词，
拒绝终端创建、后续输入、Pi 策略和显式自动批准；仅在正常退出且完整结果验证通过后发布第 1 轮。
OpenCode 可传原生 `provider/model`，但拒绝档位 / variant 覆盖；
AGY 的模型和档位选项须由本机帮助声明支持。
启动回执仅记录请求 / 实际传递的选项；没有可信 Worker 证据时，实际模型和档位仍为未知。
`doctor --worker all` 只检查本机 CLI 可用性，不证明路由准入、任务完成或工程验收。

使用 `agent-bridge create --worker dsh --cwd <path> --prompt <text>`，等待
`wait --session <handle> --for exit` 成功后，通过 `output --session <handle> --turn 1`
读取结果（来源 `dsh_headless_jsonl`）。DSH 接收 `--profile headless --json -`，
提示词通过 UTF-8 stdin 传入并以 EOF 结束。只有完整的同会话 JSONL 流以非空
`final` 且 `reason.kind=completed` 结束，并且进程正常退出，才发布结果。
DSH 拒绝 `--model`、`--effort`、`--always-approve`、`--pi-policy` 和终端创建；
模型与档位由 DSH profile 配置，不支持后续输入。

DSH 按 `DSH_BIN`、PATH（Windows exe/cmd/bat）、平台安装位置的顺序发现：
Windows 为 `%LOCALAPPDATA%/Programs/DeepSeek Harness/resources/runtime/cli/bin/dsh.cmd`，
macOS 为 `/Applications/DeepSeek Harness.app/Contents/Resources/runtime/cli/bin/dsh`，
其他 Unix 为 `~/.local/bin/dsh`。`agent-bridge doctor --worker dsh`（也包含在 `all` 中）
探测 `--version` 和 `--profile headless --help` 是否声明 `--json`，每项超时 5 秒。
它不发起推理或修改 profile，实际模型和档位仍未知。
离线测试使用临时 CLI 替身；原生验收需显式执行
`node scripts/dsh-worker-probe.mjs --run-live <absolute-bridge> <absolute-dsh> <absolute-dedicated-temp-root>`。
结果与清理边界见 [Worker 生命周期](docs/subsystems/worker-and-pty.md)。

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

- **零跳动双宿主分组与 Tab 切换**：按在线监督者（`AGY` / `Codex`）归组展示 Worker 会话（`Codex` / `Pi` / `OpenCode` / `AGY` / `DSH`），创建顺序严格稳定、元数据区固定 7 槽位网格，高频 Hook 刷新绝不抖动。
- **实时只读流 + 键鼠安全接管**：默认以只读实时模式还原彩色 ANSI 输出，开启顶栏**键鼠开关**后，需点击目标终端激活，才能输入与在终端内使用鼠标滚轮/触摸板滚动；未激活时可正常滚动网页，点击终端外部可退出激活，刷新页面后开关自动关闭。headless Worker 不支持键盘接管；关闭网页或 `egui` 桌面窗仅分离视图，绝不终止后台 Worker。
- **全链路 Hook 与租约遥测**：直观呈现会话 ID、PID、工作目录、监督者在线租约状态及可用的 Hook 事件（`session_start`、`user_prompt_submit`、`pre_tool_use`、`post_tool_use`、`stop` 等），支持单会话或整组一键清理。
- **自适应主题与 15 国语言**：支持自动 / 浅色 / 深色主题，内置 `en`、`zh-CN`、`zh-TW`、`ja`、`ko`、`ru`、`es`、`fr`、`de`、`id`、`th`、`vi`、`ar`（RTL 布局）、`pt-BR`、`pt-PT` 共 15 种语言。

---

## ✨ 核心工程特性

- **单机轻量 PTY + Headless 运行时（Win / macOS / Linux）**：单守护进程托管交互 PTY 会话与单次 headless Worker（`agent-bridge-runtime-v1-*` 命名管道 / Unix Socket），无 Python 服务或云端依赖。
- **Windows 沙盒与终端深度加固**：自动应对 `WinSta0\exebox-*` 隔离桌面引发的 `-1073741502`（`STATUS_DLL_INIT_FAILED`）、自动附带 `codex --no-daemon`、`.cmd` 包装脚本直接解包为原生 `.exe`、Node 或 Electron `app.asar` 入口，headless Worker 绝不回退 `cmd.exe`、Codex `PasteBurst` 粘贴后延迟 `200ms` 提交回车，以及 Job Object 进程树全量兜底清理。
- **原生桌面接管终端 + 交互式配置 TUI**：`agent-bridge terminal --session <id>` 打开硬件加速 `eframe`/`egui` 窗口（`Consolas` + 中文字体回退链）；终端无参数运行 `agent-bridge` 即进入字符图形菜单完成安装、体检与服务端控制。
- **双宿主无损部署与 Hook 合并**：`agent-bridge install` 仅在 `~/.agent-bridge/bin/` 部署单份全局二进制，分发轻量化 Codex Skill 与 Antigravity 原生插件清单，并**无损合并** `~/.codex/hooks.json`（保留 `rtk hook codex` 等已有 Hook）。
- **双通道高可靠 Hook 投递**：`agent-bridge __hook` 优先走本地 IPC，在受限环境自动回退至带 `X-Agent-Bridge-Hook-Token` 校验的回环 HTTP 接口（`POST /api/hooks`，端点信息保存在仅当前用户可读写的 `hook-endpoint.json`），并支持基于规范化 `cwd` 的延迟会话绑定。
- **宿主租约、停滞超时与孤儿清理**：内置宿主心跳租约（默认 `600s`）与孤儿宽限期（默认 `1800s`），`wait` 默认采用 `300s` 基于进展的停滞超时（支持 `--no-timeout`），并提供 `close-client` 一键销毁当前对话派生的全部子进程。

---

## 📖 常用命令与环境变量

`create` 必须按准入矩阵显式指定 `--worker codex|pi|opencode|agy|dsh`。
创建态 `terminal` 仅接受 Codex 或 Pi；以下 `<id>` 应替换为创建时返回的会话句柄。

```bash
# 交互 PTY：AGY 派发 Codex，或任一受支持宿主派发 Pi
# AGY -> Codex 的 --always-approve 映射为 -s workspace-write -a never
agent-bridge create --worker codex --cwd /path/to/worktree --owner "my-task" --prompt "Objective: ..." --always-approve
agent-bridge create --worker pi --cwd /path/to/repo --owner "my-task" --prompt "Objective: ..." --model provider/id:high
agent-bridge wait --session <id> --for tui-idle
agent-bridge read --session <id> --cursor 0 --limit 4096 --wait-ms 5000
agent-bridge output --session <id> --turn 1   # Pi：仅在本轮有结果回执时读取
agent-bridge send --session <id> --text "Challenge round 1: ..."
agent-bridge wait --session <id> --for tui-idle
agent-bridge close --session <id>

# Headless：选择一条 create 命令；OpenCode/AGY 必须由已识别的 Codex 宿主调用
agent-bridge create --worker opencode --cwd /path/to/repo --owner "my-task" --prompt "Objective: ..." --model provider/model
agent-bridge create --worker agy --cwd /path/to/repo --owner "my-task" --prompt "Objective: ..."
# DSH 接受已识别的 AGY/Codex 宿主；模型和档位来自 profile
agent-bridge create --worker dsh --cwd /path/to/repo --owner "my-task" --prompt "Objective: ..."
agent-bridge wait --session <id> --for exit
agent-bridge output --session <id> --turn 1   # 仅在正常退出且完整结果验证通过后读取
agent-bridge close --session <id>

# 查看、诊断与清理
agent-bridge server ui     # http://127.0.0.1:47654
agent-bridge terminal --session <id>   # 仅限交互 PTY 会话
agent-bridge doctor --worker all
agent-bridge close-client   # 关闭当前 CODEX_THREAD_ID / ANTIGRAVITY_CONVERSATION_ID 所属会话
```

`wait` 默认采用 300s 基于进展的停滞超时（`--no-timeout` 可禁用）。
`tui-idle` 不等于任务完成。通过 `show --session <id>` 查看 `blocked_reason`：
Codex 的目录信任 / Hook / 审批提示及 Pi 的权限或输入等待可能需要 `send` 回复或 PTY 接管。
绝不向 headless 会话发送后续输入。

<details>
<summary>主要环境变量一览表</summary>

| 变量 | 说明 |
| --- | --- |
| `CODEX_BIN` / `PI_BIN` / `OPENCODE_BIN` / `AGY_BIN` / `DSH_BIN` | 覆盖对应 Worker 的可执行文件路径 |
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

一次性 `codex exec` 每轮结束后进程即销毁，无法保留完整交互式 TUI 状态，也不方便中途人工接管。`agent-bridge` 在单机 Rust PTY 守护进程内维持活会话，既能让主 Agent 多轮 `send` 打回返修，又能随时通过 WebUI 或 `egui` 桌面终端实时查看并插手干预，这些交互能力适用于 Codex/Pi。OpenCode、AGY 和 DSH 在同一守护进程中使用单次 headless JSON/JSONL，并提供经过验证的按轮结果。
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

Antigravity 的工具 shell 运行在受限桌面 `WinSta0\exebox-*` 上，会导致 Codex `mxc` 沙盒加载 `user32.dll` 失败（`STATUS_DLL_INIT_FAILED` / `-1073741502`）。`agent-bridge` 在拉起守护进程与子进程时自动重置 `lpDesktop = "WinSta0\\Default"` 并在本机 Codex 帮助声明支持时注入 `--no-daemon`，避免复用残留在 `exebox-*` 上的共享 `app-server`。
</details>

<details>
<summary><strong>Q5：是否存在遥测上报、Token 抽取或封号风险？</strong></summary>

零遥测、零凭证抽取。`agent-bridge` 仅通过本地 PTY 或 headless stdio 调用你本机已登录的 `codex`、`pi`、`opencode`、`agy` 和 `dsh` CLI，所有 HTTP 与 IPC 接口均严格绑定在本地回环与当前用户权限下，不产生任何第三方转发请求。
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
