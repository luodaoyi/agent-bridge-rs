# Usage & Daily Supervisor Workflow

`agent-bridge` orchestrates interactive PTY worker sessions (`codex`, `grok`, `pi`) from a supervisor host (`Antigravity` or `Codex`) through one shared local Runtime.

## 1. Core Supervisor Loop

```bash
# 1. Inspect runtime/hooks once if needed
agent-bridge status install
agent-bridge server status

# 2. Create a worker session (--worker is required)
agent-bridge create --worker codex --cwd /path/to/worktree --owner "my-task" --prompt "Single-line delegation contract" --always-approve

# 3. Wait for idle (default: 300s stall timeout) and read incremental output
agent-bridge wait --session <id> --for tui-idle
agent-bridge read --session <id> --cursor 0 --limit 4096 --wait-ms 5000

# 4. Send targeted follow-up / adversarial review feedback
agent-bridge send --session <id> --text "Challenge round 1: ..."
agent-bridge wait --session <id> --for tui-idle

# 5. Close when finished
agent-bridge close --session <id>
# Or close all sessions owned by the current host conversation/thread:
agent-bridge close-client
```

## 2. Progress-Based Stall Timeout vs `--no-timeout`

Interactive workers can legitimately run for many minutes while making steady tool/output progress. `wait` uses a **progress-based stall timeout** by default instead of killing active runs at a fixed wall-clock limit:

| Mode | Flag | Behavior |
| --- | --- | --- |
| **Default (300s stall)** | *(omit timeout flags)* | Resets the 300s countdown whenever PTY output or hook progress advances; fails with `stalled: true` only after 300s of zero progress |
| **Custom stall window** | `--stall-timeout-ms <ms>` | Custom inactivity threshold before reporting `stalled: true` |
| **Hard wall-clock cap** | `--timeout-ms <ms>` | Hard total deadline regardless of output progress |
| **Unlimited wait** | `--no-timeout` | Waits indefinitely until `--for tui-idle` or `--for exit` (with periodic 30s lease-renewing wait slices) |

## 3. Direct Codex CLI Discipline

Supervisor agents on AGY and Codex should always dispatch Codex tasks via `agent-bridge create --worker codex ...` (enforced by `SKILL.md` and host rules) instead of running `codex` directly in tool shells, so sessions stay interactive, isolated, and visible in the WebUI.

## 4. WebUI & Native `egui` Takeover

- **WebUI (`agent-bridge server ui` -> `http://127.0.0.1:47654`)**:
  - Streams live ANSI terminal output and lifecycle hook telemetry (`session_start`, `user_prompt_submit`, `pre_tool_use`, `post_tool_use`, `stop`).
  - Toggle **Keyboard** in the top bar for direct interactive input.
  - Displays a **Restart** button when a newer installed binary is available on disk so you can upgrade the Runtime cleanly between tasks.
- **Native Desktop Terminal (`agent-bridge terminal --session <id>`)**:
  - Opens an `eframe`/`egui` window attached to the live PTY session.
  - Closing the browser tab or `egui` window **only detaches** your view; the worker keeps running in the background.

## 5. Diagnostics & Status Fields

| Field / State | Meaning | Recommended Action |
| --- | --- | --- |
| `stalled: true` | Worker produced no PTY or hook progress for the stall window | Run `read` / `show` or attach via `server ui` / `terminal` to inspect or `--interrupt` |
| `runtime_restarted: true` | The global Runtime restarted while `wait` was in flight | Inspect `list` / `show`; re-create sessions if they were terminated by a manual restart |
| `blocked_reason` | Worker is waiting on an interactive prompt (e.g. `codex-trust-directory`, `codex-hook-trust`, `codex-approval-prompt`, `grok-project-directory`, `pi-trust-prompt`) | Inspect `show --session <id>`, reply with `send --text`, or take over in `terminal` / WebUI |

## 6. Environment Variables

| Variable | Default | Purpose |
| --- | --- | --- |
| `AGENT_BRIDGE_HOME` | `~/.agent-bridge` | Global binary & install home |
| `AGENT_BRIDGE_WEB_ADDR` | `127.0.0.1:47654` | Loopback WebUI & HTTP hook listen address |
| `CODEX_BIN` / `GROK_BIN` / `PI_BIN` | `PATH` lookup | Override worker CLI executable path |
| `AGENT_BRIDGE_ALLOWED_ROOTS` | Unset (all allowed) | Restrict accepted `--cwd` roots |
| `AGENT_BRIDGE_CLIENT_LEASE_SECONDS` | `600` | Client heartbeat lease duration |
| `AGENT_BRIDGE_ORPHAN_GRACE_SECONDS` | `1800` | Idle orphan cleanup grace period |
| `AGENT_BRIDGE_CJK_FONT` / `AGENT_BRIDGE_CJK_FONT_INDEX` | Auto-detect | Override `egui` CJK fallback font |
| `AGENT_BRIDGE_DISABLE_UPDATE_CHECK` | Unset | Disable GitHub release update check |
