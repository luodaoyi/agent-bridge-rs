---
name: grok-worker
description: Use Grok Build CLI as a persistent local coding subagent via agent-bridge when Antigravity (AGY) owns roadmap planning, task contracts, independent verification, and adversarial code review/challenges.
---

# Grok Worker via Agent Bridge (AGY Supervisor)

Invoke `agent-bridge` directly from `PATH` (or from `AGENT_BRIDGE_HOME/bin/agent-bridge`, defaulting to `~/.agent-bridge/bin/agent-bridge` on Unix and `%USERPROFILE%\.agent-bridge\bin\agent-bridge.exe` on Windows).

## Workflow

1. **Bootstrap**:
   - `agent-bridge hooks status --worker grok` (install with `hooks install --worker grok` if `installed: false`).
   - `agent-bridge server status` (start with `server start` if stopped; `create` also starts the persistent global Runtime on demand).
2. **Plan & Dispatch**:
   - AGY writes a bounded delegation contract (objective, allowed write set, acceptance criteria, required checks, constraints) flattened to one line:
   ```text
   agent-bridge create --worker grok --cwd <absolute-worktree-path> --owner "<short-AGY-conversation-title>" --prompt "<single-line-delegation-contract>" [--always-approve] [--model <model>]
   ```
3. **Wait & Independent Verification**:
   `wait` defaults to a **300s progress-based stall timeout** (or pass `--no-timeout` for unbounded waits):
   ```text
   agent-bridge wait --session <session> --for tui-idle
   agent-bridge read --session <session> --cursor 0 --limit 4096 --wait-ms 5000
   ```
   - Handle `blocked_reason` (`grok-project-directory`, `grok-interactive-prompt`, or hook waiting state), `stalled`, and `runtime_restarted` by inspecting `show` and replying with `send --text`.
   - Independently inspect `git status` / `git diff` and re-run required checks yourself.
4. **Challenge & Close**:
   - Send targeted follow-up fixes to the same session with `send --text` (max 3 challenge rounds before escalating to the user).
   - Close finished sessions with `agent-bridge close --session <session>` or `agent-bridge close-client`.
