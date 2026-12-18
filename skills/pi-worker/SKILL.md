---
name: pi-worker
description: Use Pi Agent CLI as a persistent local coding subagent via agent-bridge when Antigravity (AGY) owns roadmap planning, task contracts, independent verification, and adversarial code review/challenges.
---

# Pi Worker via Agent Bridge (AGY Supervisor)

Invoke `agent-bridge` directly from `PATH` (or from `AGENT_BRIDGE_HOME/bin/agent-bridge`, defaulting to `~/.agent-bridge/bin/agent-bridge` on Unix and `%USERPROFILE%\.agent-bridge\bin\agent-bridge.exe` on Windows).

## Invoke-Only Policy

- `agent-bridge` only **invokes** the local `pi` CLI (`PI_BIN` or `PATH`) and passes `--model` when requested.
- It does **not** install global Pi hooks or read/modify `~/.pi/` configuration.
- If `pi` is missing on the machine, `create --worker pi` / `doctor --worker pi` fails fast and reminds the user to install Pi Agent locally (`pnpm add -g @mariozechner/pi-coding-agent` or `npm install -g @mariozechner/pi-coding-agent`).

## Workflow

1. **Bootstrap**:
   - `agent-bridge server status` (start with `server start` if stopped; `create` also starts the persistent global Runtime on demand).
2. **Plan & Dispatch**:
   - AGY writes a bounded delegation contract flattened to one line:
   ```text
   agent-bridge create --worker pi --cwd <absolute-worktree-path> --owner "<short-AGY-conversation-title>" --prompt "<single-line-delegation-contract>" [--always-approve] [--model <provider/id[:thinking]>]
   ```
3. **Wait & Independent Verification**:
   `wait` defaults to a **300s progress-based stall timeout** (or pass `--no-timeout` for unbounded waits):
   ```text
   agent-bridge wait --session <session> --for tui-idle
   agent-bridge output --session <session> --turn latest --out ./pi-report.txt
   ```
   - `show` only captures the current terminal viewport; use `agent-bridge output --session <session> --turn latest --out <path>` (or paginated `--offset` / `--limit`) to retrieve full, ANSI-free turn transcripts without hitting host stdout preview truncation.
   - Use `agent-bridge read --session <session> --cursor 0 --limit 65536 --wait-ms 500` only when inspecting raw PTY byte streams (limit range `1..=65536` bytes; server retains the latest 512 KiB).
   - Handle `blocked_reason` (`pi-trust-prompt` or `ui_prompt_start` waiting state), `stalled`, and `runtime_restarted` by inspecting `show` and replying with `send --text`.
   - Independently inspect `git status` / `git diff` and re-run required checks yourself.
4. **Challenge & Close**:
   - Send targeted follow-up fixes to the same session with `send --text` (max 3 challenge rounds before escalating to the user).
   - Close finished sessions with `agent-bridge close --session <session>` or `agent-bridge close-client`.
