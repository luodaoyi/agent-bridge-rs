---
name: pi-worker
description: Use Pi Agent CLI as a persistent local coding subagent via agent-bridge when Antigravity (AGY) owns roadmap planning, task contracts, independent verification, and adversarial code review/challenges.
---

# Pi Worker via Agent Bridge (AGY Supervisor)

Resolve `<skill-dir>` as the directory containing this `SKILL.md` (`skills/pi-worker/`), so the plugin root is `<plugin-root> = <skill-dir>/../..`. Resolve `<bridge>` once per task from the actual host OS and architecture:

- On Unix, run `uname -s` and `uname -m` once.
- On Windows, run `powershell -NoProfile -Command "[System.Runtime.InteropServices.RuntimeInformation]::OSArchitecture.ToString()"` once (`X64` -> `x86_64`, `Arm64` -> `arm64`).

| Host | Executable |
| --- | --- |
| Windows x86_64 | `<plugin-root>/bin/windows-x86_64/agent-bridge.exe` |
| Windows ARM64 | `<plugin-root>/bin/windows-arm64/agent-bridge.exe` |
| Linux x86_64 | `<plugin-root>/bin/linux-x86_64/agent-bridge` |
| Linux ARM64 | `<plugin-root>/bin/linux-arm64/agent-bridge` |
| macOS x86_64 | `<plugin-root>/bin/macos-x86_64/agent-bridge` |
| macOS ARM64 | `<plugin-root>/bin/macos-arm64/agent-bridge` |

## Invoke-Only Policy

- `agent-bridge` only **invokes** the local `pi` CLI (`PI_BIN` or `PATH`) and passes `--model` when requested.
- It does **not** install global Pi hooks or read/modify `~/.pi/` configuration.
- If `pi` is missing on the machine, `create --worker pi` / `doctor --worker pi` fails fast and reminds the user to install Pi Agent locally (`pnpm add -g @mariozechner/pi-coding-agent` or `npm install -g @mariozechner/pi-coding-agent`).

## Workflow

1. **Bootstrap**:
   - `<bridge> server status` (start with `server start` if stopped; if the host's process container/Job Object terminates detached processes between tool calls, run `<bridge> server run` as a persistent background daemon task instead).
2. **Plan & Dispatch**:
   - AGY writes a bounded delegation contract flattened to one line:
   ```text
   <bridge> create --worker pi --cwd <absolute-worktree-path> --owner "<short-AGY-conversation-title>" --prompt "<single-line-delegation-contract>" [--always-approve] [--model <provider/id[:thinking]>]
   ```
3. **Wait & Independent Verification**:
   ```text
   <bridge> wait --session <session> --for tui-idle --timeout-ms 300000
   <bridge> read --session <session> --cursor 0 --limit 4096 --wait-ms 5000
   ```
   - Handle `blocked_reason` (`pi-trust-prompt` or `ui_prompt_start` waiting state) by inspecting `show` and replying with `send --text`.
   - Independently inspect `git status` / `git diff` and re-run required checks yourself.
4. **Challenge & Close**:
   - Send targeted follow-up fixes to the same session with `send --text` (max 3 challenge rounds before escalating to the user).
   - Close finished sessions with `<bridge> close --session <session>` or `<bridge> close-client`.
