---
name: agent-bridge
description: Use Grok Build (or Codex) as a persistent local coding subagent for implementation, repair, testing, and follow-up work through the bundled agent-bridge Runtime CLI on Windows, Linux, or macOS. Use when the supervisor agent should delegate a bounded task while retaining planning, adversarial review, and final verification ownership, when machine-readable create/read/wait/send control or the localhost session WebUI is useful, or when the user explicitly asks for agent-bridge, grok, or codex subagents. Requires an authenticated worker CLI.
---

# Agent Bridge Local Runtime (Codex Host)

Resolve `<bridge>` once per task from the single global install location (`AGENT_BRIDGE_HOME` if set, otherwise `~/.agent-bridge` / `%USERPROFILE%\.agent-bridge`) and reuse that absolute path for every later command:

- On Unix: `"${AGENT_BRIDGE_HOME:-$HOME/.agent-bridge}/bin/agent-bridge"`
- On Windows: `Join-Path $(if ($env:AGENT_BRIDGE_HOME) { $env:AGENT_BRIDGE_HOME } else { Join-Path $env:USERPROFILE '.agent-bridge' }) 'bin\agent-bridge.exe'`

If the global binary is missing, fall back to `agent-bridge` on `PATH` only if installed globally, or stop and instruct the user to run `agent-bridge install`. Do not invoke Python or look for binaries inside `<skill-dir>/bin/`.

## Subagent Model

Treat each created worker session as a persistent subagent handle, not as a one-shot shell command. The host agent (Codex) owns task decomposition, integration, user communication, independent diff/test verification, and challenge feedback; the worker (`--worker grok`) owns the concrete implementation task delegated to that session.

Before `create`, define a delegation contract containing:

- one bounded objective and the repository context needed to act;
- the allowed write set and any shared-resource lock;
- observable acceptance criteria and the exact checks to run;
- relevant repository constraints and prohibited external or irreversible actions.

Reuse the same session for questions, evidence, corrections, and retries on that task. For a user-authorized task in a trusted repository, pass `--always-approve` when the delegation contract is sufficiently bounded.

## Workflow

1. Inspect the repository, current changes, constraints, and acceptance criteria.
2. Bootstrap Hooks and the Runtime before any command that can auto-start the singleton:
   - Run `<bridge> hooks status --worker grok` first. If its JSON reports `installed: true`, do not run `hooks install`. Otherwise run `<bridge> hooks install --worker grok` from a writable user context, then confirm with `hooks status --worker grok`.
   - Run `<bridge> server status` before `list`, `create`, `show`, `read`, `send`, `write`, `resize`, `wait`, `close`, `heartbeat`, `close-client`, `terminal`, or `server ui`.
   - If `server status` reports stopped, run `<bridge> server start` from a writable user context and require a successful `server status` before continuing.
   - Run `<bridge> doctor --worker grok` only when worker availability is uncertain.
3. Create one focused session per delegated task. **`--worker` is required** (`--worker grok` or `--worker pi` when delegating from Codex). Flatten `--prompt` to one line (replace CR/LF with spaces).

```text
<bridge> create --worker grok --cwd <absolute-repository-path> --owner "<short-conversation-title>" --prompt "<single-line-delegation-contract>" [--always-approve] [--model <model>]
<bridge> create --worker pi --cwd <absolute-repository-path> --owner "<short-conversation-title>" --prompt "<single-line-delegation-contract>" [--always-approve] [--model <provider/id[:thinking]>]
```

4. Wait for idle and read output:

```text
<bridge> wait --session <session> --for tui-idle --timeout-ms 300000
<bridge> read --session <session> --cursor 0 --limit 4096 --wait-ms 5000
```

5. Check `blocked_reason`, `activity`, `hook_event`, `tool_name`, and `waiting_reason`. If blocked, inspect `show` and reply with `send --text`. Refresh long leases with `heartbeat`.
6. When idle, independently inspect `git status`, `git diff`, and run required checks yourself — never trust worker self-reports alone. Send targeted follow-up fixes via `send --text` in the same session.
7. Close finished sessions with `close --session <session>` or end all sessions owned by this host conversation with `close-client` (alias `close-codex`).

## WebUI & Human Takeover

- `<bridge> server ui` opens the local WebUI (default `http://127.0.0.1:47654`, configured via `AGENT_BRIDGE_WEB_ADDR`).
- `<bridge> terminal --session <session>` attaches the egui terminal for manual takeover; closing the window only detaches.

## Command Rules

- Required `--worker grok|codex|pi` on `create` and creation-mode `terminal`.
- `AGENT_BRIDGE_ALLOWED_ROOTS`, `AGENT_BRIDGE_CLIENT_LEASE_SECONDS`, `AGENT_BRIDGE_ORPHAN_GRACE_SECONDS`, `AGENT_BRIDGE_WEB_ADDR` govern policy; `GROK_BIN` / `CODEX_BIN` / `PI_BIN` override worker binaries.
- `--worker pi` is invoke-only (never touches `~/.pi/` configs) and reminds the user to install Pi Agent locally if `pi` is missing.
