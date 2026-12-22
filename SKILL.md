---
name: agent-bridge
description: Use Codex, Pi, OpenCode, or Gemini as local workers through the global agent-bridge Runtime. Delegate bounded tasks while retaining planning, independent review, and final verification.
---

# Agent Bridge Local Runtime

Use the installed agent-bridge CLI and its shared local Runtime. Supported Workers are Codex, Pi, OpenCode, and Gemini.

Keep each delegated task bounded. State the objective, allowed files, acceptance checks, and prohibited actions before creating a session. Reuse the same session for related corrections and close it when finished.

The host agent owns requirements, integration, independent diff review, testing, and final acceptance. A Worker owns the implementation assigned to its session. Verify the cumulative diff and run deterministic behavior tests against real inputs and outputs.

Use agent-bridge create --worker <codex|pi|opencode|gemini> ... . Do not invoke Worker CLIs directly or create a second Runtime. OpenCode and Gemini require a non-empty prompt and use the headless result path. Pi reports are session-bound.

Keep scope small. Prefer root-cause fixes, deletion, and simple local refactoring. Reject speculative defenses, duplicate validation, unrelated changes, and patches that compensate for earlier patches. Stop and reassess the design when the same cause survives two corrections.

The Runtime is local only. It does not extract credentials, modify Pi configuration, or send work to a remote service.