# Usage & Daily Supervisor Workflow

`agent-bridge` orchestrates interactive PTY sessions (`codex`, `pi`) and headless JSON/JSONL workers (`opencode`, `agy`, `dsh`) from a supervisor host (`Antigravity` or `Codex`) through one shared local Runtime.

## 1. Interactive PTY Supervisor Loop

```bash
# 1. Inspect runtime/hooks once if needed
agent-bridge status install
agent-bridge server status

# 2. AGY -> Codex only; either host may instead use --worker pi
agent-bridge create --worker codex --cwd /path/to/worktree --owner "my-task" --prompt "Single-line delegation contract" --always-approve

# 3. Wait for idle (default: 300s stall timeout) and read incremental output
agent-bridge wait --session <id> --for tui-idle
agent-bridge read --session <id> --cursor 0 --limit 4096 --wait-ms 5000

agent-bridge output --session <id> --turn 1   # Pi only, after a receipt for this turn

# 4. Send targeted follow-up / adversarial review feedback
agent-bridge send --session <id> --text "Challenge round 1: ..."
agent-bridge wait --session <id> --for tui-idle

# 5. Close when finished
agent-bridge close --session <id>
# Or close all sessions owned by the current host conversation/thread:
agent-bridge close-client
```

### Headless workflow and admission

`create --worker codex|pi|opencode|agy|dsh` follows seven supported routes:

| Host | Admitted Workers |
| --- | --- |
| Antigravity (AGY) | Codex, Pi, DSH |
| Codex | Pi, OpenCode, AGY, DSH |

Codex -> Codex is rejected before launch. OpenCode/AGY require recognized Codex hosts;
DSH requires recognized AGY/Codex hosts. Unmarked / `unknown` clients retain manual
Codex/Pi compatibility only, not a third supported host. Host labels are declarations,
not authentication or permission grants.

```bash
# Choose ONE command and retain its returned session handle
# OpenCode / AGY: recognized Codex host only
agent-bridge create --worker opencode --cwd /path/to/repo --owner "my-task" --prompt "Objective: ..." --model provider/model
agent-bridge create --worker agy --cwd /path/to/repo --owner "my-task" --prompt "Objective: ..."
# DSH: recognized AGY or Codex host; profile controls model / effort
agent-bridge create --worker dsh --cwd /path/to/repo --owner "my-task" --prompt "Objective: ..."
agent-bridge wait --session <id> --for exit
agent-bridge output --session <id> --turn 1
agent-bridge close --session <id>
```

Headless Workers require a non-empty prompt and reject terminal creation, follow-up
`send` / raw input, Pi policies, and explicit auto-approval. Creation-mode `terminal`
accepts only Codex/Pi. OpenCode accepts a native `provider/model`, but rejects effort /
variant overrides; AGY model and effort depend on locally declared help support.
DSH rejects `--model` and `--effort` and uses `--profile headless --json -` with UTF-8
stdin followed by EOF. Bridge does not modify its profile.

Successful exit alone is insufficient: turn 1 is published only after a complete
validated result (`opencode_headless_jsonl`, `agy_headless_json`, or `dsh_headless_jsonl`).
Errors, truncated streams, or missing terminal events publish no report. A launch
receipt records requested/applied options; actual model and effort remain unknown
without trustworthy Worker evidence. Neither PTY idle nor a completed result proves
engineering acceptance; independently review changes and run relevant checks.

## 2. Progress-Based Stall Timeout vs `--no-timeout`

Interactive workers can legitimately run for many minutes while making steady tool/output progress. `wait` uses a **progress-based stall timeout** by default instead of killing active runs at a fixed wall-clock limit:

| Mode | Flag | Behavior |
| --- | --- | --- |
| **Default (300s stall)** | *(omit timeout flags)* | Resets the 300s countdown whenever PTY output or hook progress advances; fails with `stalled: true` only after 300s of zero progress |
| **Custom stall window** | `--stall-timeout-ms <ms>` | Custom inactivity threshold before reporting `stalled: true` |
| **Hard wall-clock cap** | `--timeout-ms <ms>` | Hard total deadline regardless of output progress |
| **Unlimited wait** | `--no-timeout` | Waits indefinitely until `--for tui-idle` or `--for exit` (with periodic 30s lease-renewing wait slices) |

## 3. Direct Codex CLI Discipline

AGY supervisors should dispatch Codex tasks via `agent-bridge create --worker codex ...` (enforced by `SKILL.md` and host rules) instead of running `codex` directly in tool shells, so sessions stay interactive, isolated, and visible in the WebUI. Codex supervisors must choose Pi, OpenCode, AGY, or DSH; Codex -> Codex is rejected.

## 4. WebUI & Native `egui` Takeover

- **WebUI (`agent-bridge server ui` -> `http://127.0.0.1:47654`)**:
  - Streams live ANSI terminal output and lifecycle hook telemetry (`session_start`, `user_prompt_submit`, `pre_tool_use`, `post_tool_use`, `stop`).
  - Enable **Keyboard & Mouse** in the top bar, then click a terminal to activate direct PTY input and wheel/trackpad scrolling inside it. Inactive terminals allow page scrolling; clicking outside deactivates the terminal, and reloading turns the switch off. Headless sessions do not accept keyboard takeover.
  - Displays a **Restart** button when a newer installed binary is available on disk so you can upgrade the Runtime cleanly between tasks.
- **Native Desktop Terminal (`agent-bridge terminal --session <id>`)**:
  - Opens an `eframe`/`egui` window attached to the live PTY session.
  - Closing the browser tab or `egui` window **only detaches** your view; the worker keeps running in the background.

## 5. Diagnostics & Status Fields

`agent-bridge doctor --worker all` checks CLI availability and declared capabilities without inference. It does not prove route admission, completion, or native account acceptance. `blocked_reason` is a PTY heuristic or structured waiting hint, not a headless success signal.

| Field / State | Meaning | Recommended Action |
| --- | --- | --- |
| `stalled: true` | Worker produced no PTY or hook progress for the stall window | Run `read` / `show` or attach via `server ui` / `terminal` to inspect or `--interrupt` |
| `runtime_restarted: true` | The global Runtime restarted while `wait` was in flight | Inspect `list` / `show`; re-create sessions if they were terminated by a manual restart |
| `blocked_reason` | Worker is waiting on an interactive prompt (e.g. `codex-trust-directory`, `codex-hook-trust`, `codex-approval-prompt`, or Pi permission / input waits) | Inspect `show --session <id>`, reply with `send --text`, or take over in `terminal` / WebUI for PTY sessions; never send follow-up input to headless Workers |

## 6. Environment Variables

| Variable | Default | Purpose |
| --- | --- | --- |
| `AGENT_BRIDGE_HOME` | `~/.agent-bridge` | Global binary & install home |
| `AGENT_BRIDGE_WEB_ADDR` | `127.0.0.1:47654` | Loopback WebUI & HTTP hook listen address |
| `CODEX_BIN` / `PI_BIN` / `OPENCODE_BIN` / `AGY_BIN` / `DSH_BIN` | `PATH` lookup | Override worker CLI executable path |
| `AGENT_BRIDGE_ALLOWED_ROOTS` | Unset (all allowed) | Restrict accepted `--cwd` roots |
| `AGENT_BRIDGE_CLIENT_LEASE_SECONDS` | `600` | Client heartbeat lease duration |
| `AGENT_BRIDGE_ORPHAN_GRACE_SECONDS` | `1800` | Idle orphan cleanup grace period |
| `AGENT_BRIDGE_CJK_FONT` / `AGENT_BRIDGE_CJK_FONT_INDEX` | Auto-detect | Override `egui` CJK fallback font |
| `AGENT_BRIDGE_DISABLE_UPDATE_CHECK` | Unset | Disable GitHub release update check |
