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
  <strong>One native Rust runtime for two hosts and five core Workers (v0.14.0).<br />
  Orchestrate <code>Codex</code>, <code>Pi</code>, <code>OpenCode</code>, <code>AGY</code>, and <code>DSH</code> from <code>Antigravity</code> or <code>Codex</code> — with live WebUI &amp; native desktop takeover.</strong>
</p>

<p align="center">
  <strong>English</strong> | <a href="README-CN.md">简体中文</a>
  &nbsp;&nbsp;·&nbsp;&nbsp;
  <a href="#-30-second-quick-start">Quick Start</a> ·
  <a href="#%EF%B8%8F-how-agent-bridge-compares-on-github">Comparison</a> ·
  <a href="#-architecture--dispatch-matrix">Architecture</a> ·
  <a href="#%EF%B8%8F-webui--native-takeover-preview">WebUI</a> ·
  <a href="#-faq">FAQ</a> ·
  <a href="https://github.com/luodaoyi/agent-bridge-rs/discussions">Discussions</a> ·
  <a href="https://luodaoyi.github.io/agent-bridge-rs/">Official Website</a>
</p>

<p align="center">
  <a href="https://luodaoyi.github.io/agent-bridge-rs/"><img alt="Website" src="https://img.shields.io/badge/Website-luodaoyi.github.io%2Fagent--bridge--rs-0284c7?logo=googlechrome&logoColor=white" /></a>
  <a href="https://github.com/luodaoyi/agent-bridge-rs/actions/workflows/ci.yml?query=branch%3Amain"><img alt="Build" src="https://img.shields.io/github/actions/workflow/status/luodaoyi/agent-bridge-rs/ci.yml?branch=main&label=build&logo=githubactions&logoColor=white" /></a>
  <a href="https://github.com/luodaoyi/agent-bridge-rs/actions/workflows/release.yml"><img alt="Release Workflow" src="https://img.shields.io/github/actions/workflow/status/luodaoyi/agent-bridge-rs/release.yml?label=release&logo=githubactions&logoColor=white" /></a>
  <a href="https://github.com/luodaoyi/agent-bridge-rs/releases/latest"><img alt="Latest Release" src="https://img.shields.io/github/v/release/luodaoyi/agent-bridge-rs?display_name=tag&sort=semver&color=blue" /></a>
  <a href="https://github.com/luodaoyi/agent-bridge-rs/releases"><img alt="Release Downloads" src="https://img.shields.io/github/downloads/luodaoyi/agent-bridge-rs/total?label=downloads&color=success" /></a>
  <a href="https://github.com/luodaoyi/agent-bridge-rs/stargazers"><img alt="Stars" src="https://img.shields.io/github/stars/luodaoyi/agent-bridge-rs?style=flat" /></a>
  <a href="https://github.com/luodaoyi/agent-bridge-rs/discussions"><img alt="Discussions" src="https://img.shields.io/github/discussions/luodaoyi/agent-bridge-rs?label=discussions&color=8b5cf6" /></a>
  <a href="https://github.com/luodaoyi/agent-bridge-rs/blob/main/LICENSE"><img alt="License" src="https://img.shields.io/github/license/luodaoyi/agent-bridge-rs?color=informational" /></a>
</p>

<p align="center">
  <img alt="Rust 2024" src="https://img.shields.io/badge/Rust-2024%20Single%20Binary-orange?logo=rust&logoColor=white" />
  <img alt="Platforms" src="https://img.shields.io/badge/Platforms-Win%20%7C%20macOS%20%7C%20Linux%20(x64%2Farm64)-lightgrey" />
  <img alt="Matrix" src="https://img.shields.io/badge/Matrix-AGY%20%2F%20Codex%20%E2%86%92%20Codex%20%7C%20Pi%20%7C%20OpenCode%20%7C%20AGY%20%7C%20DSH-6366f1" />
  <img alt="WebUI" src="https://img.shields.io/badge/WebUI-xterm.js%20%2B%2015%20Locales%20(RTL)-10b981" />
  <img alt="GUI" src="https://img.shields.io/badge/Desktop%20GUI-eframe%20%2F%20egui-f59e0b" />
</p>

> [!NOTE]
> `agent-bridge` is a 100% local-first runtime with zero cloud relays, zero credential extraction, and zero telemetry — invoking only your locally installed official CLIs (`codex`, `pi`, `opencode`, `agy`, `dsh`) over isolated `agent-bridge-runtime-v1-*` IPC and `127.0.0.1:47654` loopback endpoints. See [SECURITY.md](SECURITY.md) and [CHANGELOG.md](CHANGELOG.md) for boundaries and release history.

---

## ⚡ 30-Second Quick Start

> **Prerequisites**: Install and authenticate at least one worker CLI on your machine (`codex --version`, `pi --version`, `opencode --version`, `agy --version`, or `dsh --version`). `agent-bridge` invokes `pi` as-is and never mutates `~/.pi/`.

> [!TIP]
> **Install via CLI in one command:**
> ```bash
> pnpm add -g agent-bridge-rs@latest && agent-bridge install && agent-bridge doctor --worker all
> ```
> **Or paste this directly into Antigravity / Codex:**
> ```text
> Install agent-bridge-rs@latest globally, run `agent-bridge install`, and verify with `agent-bridge doctor --worker all`.
> ```

<details>
<summary>Alternative installation (npm / Cargo source) &amp; what <code>agent-bridge install</code> deploys</summary>

**Using `npm` or building from source:**
```bash
# npm
npm install -g @asural/agent-bridge@latest

# or from source (Rust 2024; build the embedded WebUI first)
cd webui && npm ci && npm run build && cd ..
cargo build --release --locked
```

**What `agent-bridge install` deploys (non-destructive):**
- **Single Global Binary**: `~/.agent-bridge/bin/agent-bridge` (or `AGENT_BRIDGE_HOME/bin/`) — shared across all AGY and Codex sessions
- **Codex Skill**: `~/.agents/skills/agent-bridge/` (`SKILL.md`, `agents/openai.yaml`)
- **Antigravity (AGY) Native Plugin**: `~/.gemini/config/plugins/agent-bridge/` (`plugin.json`, `skills/{codex,pi}-worker/SKILL.md`)
- **Lifecycle Hooks**:
  - **Codex**: non-destructively merged into `~/.codex/hooks.json` (8 lifecycle events; preserves existing third-party hooks like `rtk hook codex`)
  - **Pi Agent**: session-scoped `-e` extension materialized inside `agent-bridge`'s private runtime directory (never reads or writes `~/.pi/`)
- **Headless Workers**: OpenCode, AGY, and DSH use per-invocation JSON/JSONL results; no Worker hooks are installed
- **Legacy Reminder**: `~/.grok/hooks/grok-bridge.json` is warned about only, never automatically deleted or modified

</details>

---

## ⚔️ How `agent-bridge` Compares on GitHub

Compared against open-source **Codex / Antigravity bridges, MCP wrappers, and subagent orchestrators** on GitHub, ordered strictly from **highest ★ to lowest ★** (snapshot: Dec 2026):

| Project | ★ Stars | Stack / Runtime | Routing Scope | Execution Model | Live WebUI / Takeover | Native Desktop GUI | Windows Hardening |
| --- | :---: | --- | --- | --- | --- | :---: | --- |
| [`openai/codex-plugin-cc`](https://github.com/openai/codex-plugin-cc) | ~35.8k | JavaScript (Node) | `Claude Code → Codex` only | One-shot / job runner | ❌ | ❌ | Standard Node child |
| [`SeemSeam/claude_codex_bridge`](https://github.com/SeemSeam/claude_codex_bridge) | ~3.6k | Python | Multi-CLI workspace | `tmux` / CLI panes | ❌ (CLI panes only) | ❌ | Requires `tmux` / WSL |
| [`raysonmeng/agent-bridge`](https://github.com/raysonmeng/agent-bridge) | ~444 | TypeScript (Node) | `Claude Code ↔ Codex` only | MCP / CLI bridge | ❌ | ❌ | Standard Node child |
| [`lbc9168/antigravity-codex-worker`](https://github.com/lbc9168/antigravity-codex-worker) | ~194 | PowerShell | `AGY → Codex` only | Scripted `codex exec` | ❌ | ❌ | PowerShell wrapper |
| [`poliucode/antigravity-codex-mcp`](https://github.com/poliucode/antigravity-codex-mcp) | ~104 | Python | `AGY → Codex` only | MCP Server | MCP App card | ❌ | Python subprocess |
| [`Lyl101010/antigravity-codex-monitor`](https://github.com/Lyl101010/antigravity-codex-monitor) | ~90 | Python | `AGY → Codex / DSH` | MCP App side panel | MCP App panel | ❌ | Python subprocess |
| **🔥 [`luodaoyi/agent-bridge-rs`](https://github.com/luodaoyi/agent-bridge-rs) (This Repo)** | **~66** | **Single Rust Binary** | **Two hosts, five core Workers (see admission matrix)** | **Persistent PTY + Headless JSON/JSONL Daemon** | **✅ Tabler + xterm.js (`15` locales + RTL, Keyboard & Mouse (click a terminal to activate))** | **✅ `egui` terminal + Setup TUI** | **✅ ConPTY + Job Object + `WinSta0\Default` + `--no-daemon` + `PasteBurst`** |
| [`agy-codex/antigravity-codex`](https://github.com/agy-codex/antigravity-codex) | ~55 | Shell / PowerShell | `AGY → Codex` only | `codex exec` / `resume` / `fork` | Sidecar card only | ❌ | Shell / PowerShell |
| [`vacuityv/codex-plugin-antigravity`](https://github.com/vacuityv/codex-plugin-antigravity) | ~38 | JavaScript (Node) | `AGY → Codex` only | Review / task runner | ❌ | ❌ | Standard Node child |

### Why Teams Pick `agent-bridge`

| Pillar | What Others Usually Do | What `agent-bridge` Delivers |
| --- | --- | --- |
| **Zero-Dependency Native Runtime** | Require Python venvs, Node daemons, `tmux`, or WSL | **One prebuilt Rust binary** for 6 targets (`win32`/`linux`/`darwin` × `x64`/`arm64`) with embedded WebUI assets (`include_bytes!`) |
| **True Interactive PTY Persistence** | Spawn one-shot `codex exec` jobs; hard to inspect or steer mid-flight | Keeps **live PTY sessions** alive in one daemon; inspect via WebSocket stream or take over interactively in **WebUI** / **native `egui` window** without killing workers on close |
| **Dual-Host, Multi-Worker Matrix** | Locked to `AGY → Codex` or `Claude → Codex` only | Supports both **Antigravity** and **Codex** as supervisors dispatching the five core Workers within the admission matrix below |
| **Battle-Tested Windows Engineering** | Break on `exebox-*` `-1073741502`, `.cmd` shims, `PasteBurst`, or leaked child processes | Solves `WinSta0\Default` desktop reset, `--no-daemon` guard, `.cmd` unwrapping to native `.exe`, Node, or Electron `app.asar` entry points, `200ms` `PasteBurst` submit split, and Job Object process-tree containment |

---

## 🧩 Architecture & Dispatch Matrix

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="./images/architecture-dark.svg" />
    <source media="(prefers-color-scheme: light)" srcset="./images/architecture-light.svg" />
    <img src="./images/architecture-light.svg" width="840" alt="agent-bridge architecture diagram" />
  </picture>
</p>

| Route | Supervisor (Plan &amp; Gate) | Worker (Edit &amp; Self-Test) | Isolation &amp; Config Hygiene |
| --- | --- | --- | --- |
| **AGY → Codex** | Antigravity plans, audits diffs, and runs adversarial challenges | `codex` edits and tests in an isolated worktree | Non-destructive merge into `~/.codex/hooks.json` |
| **AGY → Pi** | Antigravity plans and challenges | `pi` executes implementation tasks | Invoke-only via private `-e` extension; zero `~/.pi/` writes |
| **Codex → OpenCode** | `codex` plans and reviews | `opencode` runs a single headless task | Private server and structured JSONL result |
| **Codex → AGY** | `codex` plans and reviews | `agy` runs a single headless task | Session settings, structured JSON result, optional model and effort |
| **Codex → Pi** | `codex` plans and reviews | `pi` executes implementation tasks | Invoke-only with optional `--model provider/id[:thinking]` |
| **AGY → DSH** | Antigravity plans and reviews | `dsh` runs a single headless task | Headless profile, UTF-8 stdin, validated JSONL final |
| **Codex → DSH** | `codex` plans and reviews | `dsh` runs a single headless task | Same profile and result contract as AGY → DSH |

The five core Workers are Codex, Pi, OpenCode, AGY, and DSH (DeepSeek Harness).
OpenCode and AGY require a recognized Codex host. DSH accepts recognized AGY and Codex hosts;
unmarked clients cannot launch it. Codex hosts cannot launch a Codex Worker.
Unmarked / `unknown` clients retain manual Codex/Pi compatibility; they are not a third supported host.
Host labels are client declarations, not authentication or permission grants.

Codex and Pi use interactive PTYs. OpenCode, AGY, and DSH require a non-empty prompt,
reject terminal creation, follow-up input, Pi policies, and explicit auto-approval,
and publish turn 1 only after successful exit plus a complete validated result.
OpenCode accepts a native `provider/model` but rejects effort / variant overrides;
AGY model and effort options require support declared by local help.
A launch receipt records requested / applied options; actual model and effort remain unknown
without trustworthy Worker evidence. `doctor --worker all` checks local CLI availability,
not route admission, task completion, or engineering acceptance.

Use `agent-bridge create --worker dsh --cwd <path> --prompt <text>`, wait for a successful
`wait --session <handle> --for exit`, then read `output --session <handle> --turn 1`
(source `dsh_headless_jsonl`). DSH receives `--profile headless --json -` and the prompt
as UTF-8 stdin followed by EOF. Only a complete single-session JSONL stream ending in a
non-empty `final` with `reason.kind=completed`, plus successful process exit, publishes a result.
DSH rejects `--model`, `--effort`, `--always-approve`, `--pi-policy`, and terminal creation;
model and effort belong to the DSH profile. Follow-up input is unsupported.

DSH discovery uses `DSH_BIN`, PATH (Windows exe/cmd/bat), then the platform installation:
`%LOCALAPPDATA%/Programs/DeepSeek Harness/resources/runtime/cli/bin/dsh.cmd` on Windows,
`/Applications/DeepSeek Harness.app/Contents/Resources/runtime/cli/bin/dsh` on macOS,
or `~/.local/bin/dsh` on other Unix systems. `agent-bridge doctor --worker dsh` (also in `all`)
probes `--version` and `--profile headless --help` for `--json`, with a 5-second timeout per probe.
It does not run inference or change profile configuration. Actual model and effort remain unknown.
Offline tests use synthetic CLIs; native acceptance requires an explicit
`node scripts/dsh-worker-probe.mjs --run-live <absolute-bridge> <absolute-dsh> <absolute-dedicated-temp-root>`.
See [Worker lifecycle](docs/subsystems/worker-and-pty.md) for result and cleanup boundaries.

---

## 🖥️ WebUI & Native Takeover Preview

The embedded **Tabler + xterm.js** console (`http://127.0.0.1:47654`) streams live ANSI output and hook telemetry over local WebSocket (`ws://127.0.0.1:47654/api/events`), paired with a native `eframe`/`egui` desktop terminal (`agent-bridge terminal --session <id>`) and an interactive Setup TUI (`agent-bridge` with no args).

<table>
  <tr>
    <td width="50%" align="center">
      <strong>🌙 Dark Theme (English)</strong><br /><br />
      <img src="images/dark-en.jpg" alt="agent-bridge WebUI dark theme in English" />
    </td>
    <td width="50%" align="center">
      <strong>☀️ Light Theme (English)</strong><br /><br />
      <img src="images/light-en.jpg" alt="agent-bridge WebUI light theme in English" />
    </td>
  </tr>
</table>

- **Zero-Jitter Supervisor Grouping &amp; Tabs**: Groups worker sessions (`Codex` / `Pi` / `OpenCode` / `AGY` / `DSH`) under each online supervisor (`AGY` / `Codex`) in deterministic creation order with fixed 7-slot metadata grids so live hook updates never cause layout jumps.
- **Read-Only Live Stream + Keyboard & Mouse Takeover**: Streams color ANSI output safely in read-only mode by default; enable **Keyboard & Mouse** in the top bar, then click a terminal to activate PTY input and wheel/trackpad scrolling inside it. Inactive terminals allow page scrolling; clicking outside deactivates the terminal, and reloading turns the switch off. You can also launch the native `egui` window for PTY input; headless Workers do not accept keyboard takeover. Closing the browser or `egui` window detaches cleanly without terminating the worker.
- **Full Hook &amp; Lease Telemetry**: Inspect session ID, PID, working directory, supervisor lease state, and available lifecycle hooks (`session_start`, `user_prompt_submit`, `pre_tool_use`, `post_tool_use`, `stop`), plus 1-click session or group cleanup.
- **Auto / Light / Dark &amp; 15 Locales**: Ships built-in translations for `en`, `zh-CN`, `zh-TW`, `ja`, `ko`, `ru`, `es`, `fr`, `de`, `id`, `th`, `vi`, `ar` (with RTL layout), `pt-BR`, and `pt-PT`.

---

## ✨ Core Engineering Highlights

- **Single Local PTY + Headless Runtime (`Win` / `macOS` / `Linux`)**: Manages interactive PTY sessions and one-shot headless workers inside one local daemon (`agent-bridge-runtime-v1-*` named pipe / Unix socket) with zero Python servers or cloud relays.
- **Windows Sandbox &amp; Terminal Hardening**: Resolves `WinSta0\exebox-*` `STATUS_DLL_INIT_FAILED` (`-1073741502`) via `WinSta0\Default` desktop reset and automatic `--no-daemon` injection, unwraps `.cmd` shims to native `.exe`, Node, and Electron `app.asar` entry points with zero `cmd.exe` fallback for headless workers, splits Codex `PasteBurst` paste + `\r` with a `200ms` guard, and enforces Job Object process-tree cleanup.
- **Native Desktop Terminal + Interactive Setup TUI**: `agent-bridge terminal --session <id>` opens a hardware-accelerated `eframe`/`egui` window (`Consolas` + CJK fallback font chain); running `agent-bridge` with no args opens a built-in TUI for install, diagnostics, and server control.
- **Non-Destructive Dual-Host Install**: `agent-bridge install` places one global binary in `~/.agent-bridge/bin/`, deploys Codex Skill and Antigravity Native Plugin manifests, and safely merges `~/.codex/hooks.json` without clobbering existing hooks (such as `rtk hook codex`).
- **Dual-Channel Hook Ingress**: `agent-bridge __hook` prefers local IPC and transparently falls back to an authenticated loopback HTTP endpoint (`POST /api/hooks` guarded by `X-Agent-Bridge-Hook-Token` and owner-only `hook-endpoint.json`), supporting lazy canonical `cwd`-based session binding.
- **Lease, Stall-Timeout & Orphan Grace**: Tracks per-supervisor heartbeats (`600s` default lease, `1800s` orphan grace period), uses a `300s` progress-based stall timeout (or `--no-timeout`) for `wait`, and provides `close-client` to tear down every subagent spawned by the current conversation or thread.

---

## 📖 CLI Workflow & Environment Variables

`create` requires `--worker codex|pi|opencode|agy|dsh` within the admission matrix.
Creation-mode `terminal` accepts only Codex or Pi. Use the returned session handle in place of `<id>`.

```bash
# Interactive PTY: Codex from AGY, or Pi from either supported host
# AGY -> Codex --always-approve maps to -s workspace-write -a never
agent-bridge create --worker codex --cwd /path/to/worktree --owner "my-task" --prompt "Objective: ..." --always-approve
agent-bridge create --worker pi --cwd /path/to/repo --owner "my-task" --prompt "Objective: ..." --model provider/id:high
agent-bridge wait --session <id> --for tui-idle
agent-bridge read --session <id> --cursor 0 --limit 4096 --wait-ms 5000
agent-bridge output --session <id> --turn 1   # Pi: only when this turn has a result receipt
agent-bridge send --session <id> --text "Challenge round 1: ..."
agent-bridge wait --session <id> --for tui-idle
agent-bridge close --session <id>

# Headless: choose ONE create command; OpenCode/AGY require a recognized Codex host
agent-bridge create --worker opencode --cwd /path/to/repo --owner "my-task" --prompt "Objective: ..." --model provider/model
agent-bridge create --worker agy --cwd /path/to/repo --owner "my-task" --prompt "Objective: ..."
# DSH accepts recognized AGY or Codex hosts; model/effort come from its profile
agent-bridge create --worker dsh --cwd /path/to/repo --owner "my-task" --prompt "Objective: ..."
agent-bridge wait --session <id> --for exit
agent-bridge output --session <id> --turn 1   # only after successful exit and validated result
agent-bridge close --session <id>

# Views, diagnostics, and cleanup
agent-bridge server ui     # http://127.0.0.1:47654
agent-bridge terminal --session <id>   # interactive PTY sessions only
agent-bridge doctor --worker all
agent-bridge close-client   # closes sessions owned by current CODEX_THREAD_ID / ANTIGRAVITY_CONVERSATION_ID
```

`wait` defaults to a 300s progress-based stall timeout (`--no-timeout` disables it).
`tui-idle` is not proof of completion. Inspect `blocked_reason` with `show --session <id>`:
Codex trust / hook / approval prompts and Pi permission or input waits may need a reply via
`send` or PTY takeover. Never send follow-up input to a headless session.

<details>
<summary>Environment Variables Reference</summary>

| Variable | Purpose |
| --- | --- |
| `CODEX_BIN` / `PI_BIN` / `OPENCODE_BIN` / `AGY_BIN` / `DSH_BIN` | Override the corresponding Worker executable path |
| `AGENT_BRIDGE_WEB_ADDR` | Loopback WebUI &amp; hook HTTP listen address (default `127.0.0.1:47654`) |
| `AGENT_BRIDGE_ALLOWED_ROOTS` | Path list restricting accepted `--cwd` roots |
| `AGENT_BRIDGE_CLIENT_LEASE_SECONDS` | Client heartbeat lease duration (default `600`) |
| `AGENT_BRIDGE_ORPHAN_GRACE_SECONDS` | Idle orphan cleanup grace period (default `1800`) |
| `AGENT_BRIDGE_CJK_FONT` / `AGENT_BRIDGE_CJK_FONT_INDEX` | Override `egui` CJK fallback font |
| `AGENT_BRIDGE_DISABLE_UPDATE_CHECK` | Disable GitHub release update check |

</details>

---

## ❓ FAQ

<details>
<summary><strong>Q1: Why a persistent Rust PTY daemon instead of one-shot <code>codex exec</code> or an MCP wrapper?</strong></summary>

One-shot `codex exec` wrappers lose interactive TUI state between turns and cannot give you a live terminal to watch or steer. `agent-bridge` keeps workers alive inside a single lightweight Rust PTY daemon so multi-round challenges (`send`), live WebUI streaming, and instant human keyboard takeover work for Codex/Pi. OpenCode, AGY, and DSH use one-shot headless JSON/JSONL with validated turn output in the same daemon.
</details>

<details>
<summary><strong>Q2: Will <code>agent-bridge install</code> overwrite my existing Codex or Pi configs?</strong></summary>

No. `agent-bridge install` performs a non-destructive merge on `~/.codex/hooks.json` (preserving third-party hooks like `rtk hook codex`), warns instead of deleting legacy `~/.grok/hooks/grok-bridge.json`, and bridges Pi via a session-scoped `-e` extension in its own private runtime directory — never reading or writing `~/.pi/`.
</details>

<details>
<summary><strong>Q3: Does closing the WebUI tab or native <code>egui</code> window kill the running worker?</strong></summary>

No. Both the WebUI (`127.0.0.1:47654`) and `agent-bridge terminal --session <id>` are detachable views over the background PTY daemon. Closing them only detaches your view; use `close`, `close-client`, or the WebUI cleanup button when you actually want to terminate workers.
</details>

<details>
<summary><strong>Q4: Why does Windows Antigravity fail with <code>-1073741502</code> in other wrappers, and how does <code>agent-bridge</code> avoid it?</strong></summary>

Antigravity's tool shell runs on a restricted `WinSta0\exebox-*` desktop whose DACL blocks `user32.dll` initialization inside Codex's `mxc` sandbox (`STATUS_DLL_INIT_FAILED`). `agent-bridge` automatically resets `lpDesktop` to `WinSta0\Default` when spawning the daemon/worker and injects `--no-daemon` for Codex so it never reuses a stale `exebox-*` `app-server`.
</details>

<details>
<summary><strong>Q5: Is there any telemetry, token extraction, or account ban risk?</strong></summary>

Zero telemetry and zero token extraction. `agent-bridge` only invokes your locally authenticated `codex`, `pi`, `opencode`, `agy`, and `dsh` binaries over local PTYs or headless stdio and binds strictly to loopback (`127.0.0.1:47654`) and owner-only IPC pipes/sockets.
</details>

---

## 📚 Documentation

- [docs/installation.md](docs/installation.md) — Single global install, persistent Runtime, and clean uninstall
- [docs/usage.md](docs/usage.md) — Supervisor loop, 300s stall timeout vs `--no-timeout`, and diagnostics
- [docs/migration-v1.md](docs/migration-v1.md) — Upgrading from `0.10.x` to `0.11.0+` without interrupting active sessions
- [AGENTS.md](AGENTS.md) — Authoritative contributor and AI agent guide
- [docs/subsystems/README.md](docs/subsystems/README.md) — Architecture and subsystem reference sheets
- [LESSONS.md](LESSONS.md) — Production postmortems and regression guards
- [CHANGELOG.md](CHANGELOG.md) — Release history
- [SECURITY.md](SECURITY.md) — Security boundaries and reporting policy
- [LICENSE](LICENSE) — MIT License
