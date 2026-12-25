# Installation & Global Runtime Setup

`agent-bridge` uses a **single global install** plus an **on-demand persistent local Runtime** shared across all Antigravity (AGY) and Codex sessions.

See the [supported host and Worker matrix](../AGENTS.md#项目定位与边界). The installer deploys Bridge integration for Codex and AGY only; it does not install new Worker CLIs. Claude Code and Anthropic official agents are not supported.

## Prerequisites

- At least one supported worker CLI installed and authenticated locally:
  - `codex --version`
  - `pi --version`
  - `opencode --version` (headless requires stable v2.0.22+ within v2 and the required help contract)
  - `agy --version`
  - `dsh --version`
- Optional for building from source: Rust 2024 toolchain and Node.js (to build `webui/dist`).

## 1. Install the Global CLI

```bash
pnpm add -g agent-bridge-rs@latest
```

Alternative channels:

```bash
# npm
npm install -g @asural/agent-bridge@latest

# from source (build webui/dist first)
cd webui && npm ci && npm run build && cd ..
cargo build --release --locked
```

## 2. Deploy Global Binary, Dual-Host Skills & Hooks

Run once from a writable user shell:

```bash
agent-bridge install
agent-bridge doctor --worker all
```

### Single Global Location (`AGENT_BRIDGE_HOME`)

`agent-bridge install` installs one canonical binary under `AGENT_BRIDGE_HOME` (defaults to `~/.agent-bridge` on Unix, `%USERPROFILE%\.agent-bridge` on Windows):

- Unix: `~/.agent-bridge/bin/agent-bridge`
- Windows: `%USERPROFILE%\.agent-bridge\bin\agent-bridge.exe`

Host plugin/skill directories **no longer store duplicate per-host binaries**. Both AGY and Codex invoke the single global binary.

### What `agent-bridge install` Deploys (Non-Destructive)

| Target | Deployed Artifacts | Notes |
| --- | --- | --- |
| **Codex Skill** | `~/.agents/skills/agent-bridge/` | `SKILL.md`, `agents/openai.yaml` |
| **AGY Native Plugin** | `~/.gemini/config/plugins/agent-bridge/` | `plugin.json`, `skills/{codex,pi}-worker/SKILL.md` |
| **Codex Hooks** | `~/.codex/hooks.json` | 8 lifecycle events; non-destructively merges `__hook --worker codex` while preserving third-party hooks (such as `rtk hook codex`) |
| **Pi Agent** | None on install | Session-scoped private `-e` extension; never reads or writes `~/.pi/` |
| **OpenCode / AGY / DSH** | No Worker hooks | Per-invocation headless JSON/JSONL; CLIs must already be installed |
| **Legacy reminder** | No deployment | Warns about `~/.grok/hooks/grok-bridge.json` (`legacy_grok_bridge_path`); never automatically deletes or modifies it |

Use `--target codex` or `--target agy` if you only want to deploy one host; the default is `all`.

Codex hosts may dispatch Pi, OpenCode, AGY, or DSH; AGY hosts may dispatch Codex, Pi, or DSH. OpenCode/AGY require recognized Codex hosts; DSH requires recognized AGY/Codex hosts. Unmarked / `unknown` clients retain manual Codex/Pi compatibility only. Host declarations do not grant permissions. `doctor --worker all` checks local availability, not route admission or live task acceptance.

Codex/Pi use PTYs; OpenCode/AGY/DSH require a non-empty prompt and reject terminal creation, follow-up input, Pi policies, and explicit auto-approval. See [usage](usage.md) for separate workflows and `blocked_reason` handling.

### Worker executable overrides

| Variable | Worker |
| --- | --- |
| `CODEX_BIN` | Codex |
| `PI_BIN` | Pi |
| `OPENCODE_BIN` | OpenCode |
| `AGY_BIN` | AGY CLI |
| `DSH_BIN` | DeepSeek Harness |

These override executable discovery; they do not install CLIs or authenticate accounts. Windows discovery respects PATH directory order for `.exe` / `.cmd` / `.bat`. Recognized native `.exe`, Node, and Electron `app.asar` shims are unwrapped directly; headless Workers never fall back to `cmd.exe`. DSH model and effort come from its headless profile, which Bridge does not modify.

## 3. On-Demand Persistent Runtime & Upgrades

`agent-bridge` requires **no OS scheduled tasks or launchd/systemd units**:

1. Any CLI command that needs the daemon (`create`, `list`, `server start`, etc.) checks if the global Runtime is already listening on `agent-bridge-runtime-v1-*`.
2. If stopped, it starts the persistent Runtime from `AGENT_BRIDGE_HOME/bin/`.
3. If already running with active sessions and you upgrade the binary on disk, the CLI **does not** force-kill your running sessions; it continues using the active Runtime (`upgrade_available: true` in `server status` / WebUI).
4. When idle, or when you click **Restart** in the WebUI (`http://127.0.0.1:47654`) or run `agent-bridge server restart`, the Runtime gracefully restarts onto the newly installed binary.

## 4. Clean Uninstall

```bash
agent-bridge uninstall          # removes managed Codex hooks for both host integrations
agent-bridge uninstall --target codex
agent-bridge uninstall --target agy
```

`agent-bridge uninstall` removes only `agent-bridge`-managed hook entries and preserves unrelated user hooks (such as `rtk hook codex`). If you also want to remove the installed host skill/plugin directories and global binary, delete `~/.agents/skills/agent-bridge/`, `~/.gemini/config/plugins/agent-bridge/`, and `~/.agent-bridge/` manually.

Legacy `grok-bridge.json` remains reminder-only during install and uninstall; remove it manually if appropriate.
