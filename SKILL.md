---
name: agent-bridge
description: Use Codex, Pi, OpenCode, AGY, or DSH as local workers through the global agent-bridge Runtime. Delegate bounded tasks while retaining planning, independent review, and final verification.
---

# Agent Bridge Local Runtime

Use the installed agent-bridge CLI and its shared local Runtime. The five core Workers are Codex, Pi, OpenCode, AGY, and DSH (DeepSeek Harness).

Keep each delegated task bounded. State the objective, allowed files, acceptance checks, and prohibited actions before creating a session. Reuse the same session for related corrections and close it when finished.

The host agent owns requirements, integration, independent diff review, testing, and final acceptance. A Worker owns the implementation assigned to its session. Verify the cumulative diff and run deterministic behavior tests against real inputs and outputs.

Use agent-bridge create --worker <codex|pi|opencode|agy|dsh> ... . Do not invoke Worker CLIs directly or create a second Runtime. OpenCode, AGY, and DSH require a non-empty prompt and use the headless result path. Pi reports are session-bound. OpenCode and AGY require a recognized Codex host; DSH accepts recognized AGY and Codex hosts. DSH runs `dsh --profile headless --json -` with the prompt on UTF-8 stdin and EOF, and publishes only a complete, successful single-session final as `dsh_headless_jsonl`. Read turn 1 after `wait --for exit`. DSH rejects `--model`, `--effort`, `--always-approve`, `--pi-policy`, and terminal creation; its profile controls model and effort. `DSH_BIN`, PATH, then platform installation paths locate it. `doctor --worker dsh` probes version and profile JSON support with a 5-second timeout, without inference or configuration changes.

Keep scope small. Prefer root-cause fixes, deletion, and simple local refactoring. Reject speculative defenses, duplicate validation, unrelated changes, and patches that compensate for earlier patches. Stop and reassess the design when the same cause survives two corrections.

The Runtime is local only. It does not extract credentials, modify Pi configuration, or send work to a remote service.