---
name: grok-worker
description: Use Grok Build CLI as a persistent local coding subagent via agent-bridge when Antigravity (AGY) owns roadmap planning, task contracts, independent verification, and adversarial code review/challenges.
---

# Grok Worker via Agent Bridge (AGY Supervisor)

Resolve `<bridge>` once per task from the single global install location (`AGENT_BRIDGE_HOME` if set, otherwise `~/.agent-bridge` / `%USERPROFILE%\.agent-bridge`):

- On Unix: `"${AGENT_BRIDGE_HOME:-$HOME/.agent-bridge}/bin/agent-bridge"`
- On Windows: `Join-Path $(if ($env:AGENT_BRIDGE_HOME) { $env:AGENT_BRIDGE_HOME } else { Join-Path $env:USERPROFILE '.agent-bridge' }) 'bin\agent-bridge.exe'`

## Workflow

1. **Bootstrap**:
   - `<bridge> hooks status --worker grok` (install with `hooks install --worker grok` if false).
   - `<bridge> server status` (start with `server start` if stopped; if the host's process container/Job Object terminates detached processes between tool calls, run `<bridge> server run` as a persistent background daemon task instead).
2. **Plan & Dispatch**:
   - AGY writes a bounded delegation contract (objective, allowed write set, acceptance criteria, required checks, constraints) flattened to one line:
   ```text
   <bridge> create --worker grok --cwd <absolute-worktree-path> --owner "<short-AGY-conversation-title>" --prompt "<single-line-delegation-contract>" [--always-approve] [--model <model>]
   ```
3. **Wait & Independent Verification**:
   ```text
   <bridge> wait --session <session> --for tui-idle --timeout-ms 300000
   <bridge> read --session <session> --cursor 0 --limit 4096 --wait-ms 5000
   ```
   - Handle `blocked_reason` (`grok-project-directory`, `grok-interactive-prompt`, or hook waiting state) by inspecting `show` and replying with `send --text`.
   - Independently inspect `git status` / `git diff` and re-run required checks yourself.
4. **Challenge & Close**:
   - Send targeted follow-up fixes to the same session with `send --text` (max 3 challenge rounds before escalating to the user).
   - Close finished sessions with `<bridge> close --session <session>` or `<bridge> close-client`.
