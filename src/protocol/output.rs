use serde::{Deserialize, Serialize};

pub(crate) const DEFAULT_OUTPUT_LIMIT: u32 = 16_384;
pub(crate) const TURN_OUTPUT_SOURCE_PI: &str = "pi_turn_transcript";
pub(crate) const TURN_OUTPUT_SOURCE_CODEX_APP_SERVER: &str = "codex_app_server";

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct TurnOutputResult {
    pub(crate) session: String,
    pub(crate) turn: u32,
    pub(crate) available_turns: Vec<u32>,
    pub(crate) source: String,
    pub(crate) offset: u64,
    pub(crate) next_offset: u64,
    pub(crate) total_bytes: u64,
    pub(crate) text: String,
    pub(crate) eof: bool,
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct TurnOutputExportResult {
    pub(crate) session: String,
    pub(crate) turn: u32,
    pub(crate) available_turns: Vec<u32>,
    pub(crate) source: String,
    pub(crate) path: String,
    pub(crate) total_bytes: u64,
    pub(crate) truncated: bool,
    pub(crate) head_preview: String,
    pub(crate) tail_preview: String,
}

#[derive(Clone, Copy, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(rename_all = "snake_case")]
pub(crate) enum ProgressKind {
    TurnStarted,
    TextDelta,
    ThinkingDelta,
    ToolArgsDelta,
    ToolStarted,
    ToolOutput,
    ToolFinished,
    TurnCompleted,
    WaitingForInput,
    PhaseChanged,
    TerminalContent,
}

#[derive(Clone, Copy, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(rename_all = "snake_case")]
pub(crate) enum WaitReason {
    Completed,
    ProcessExited,
    WaitingForInput,
    Stalled,
    ToolSilent,
    WallTimeout,
    RuntimeRestarted,
}

/// Independent of the legacy wait condition: idle is not proof of a completed turn.
#[derive(Clone, Copy, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(rename_all = "snake_case")]
pub(crate) enum SessionOutcome {
    TurnCompleted,
    TurnFailed,
    TurnInterrupted,
    SettledUnconfirmed,
    PtyIdle,
    PermissionWaiting,
    InputWaiting,
    ProcessExited,
    ProcessFailed,
    Stopped,
    Stalled,
    WallTimeout,
    RuntimeRestarted,
}
