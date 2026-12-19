use std::{
    fmt::{self, Display},
    str::FromStr,
};

use anyhow::{Result, bail};
use serde::{Deserialize, Serialize};

#[derive(Clone, Copy, Debug, Default, Deserialize, Eq, PartialEq, Serialize)]
#[serde(rename_all = "snake_case")]
pub(crate) enum WorkerKind {
    #[default]
    Grok,
    Codex,
    Pi,
    Agy,
    #[serde(rename = "opencode")]
    OpenCode,
    Gemini,
    #[serde(rename = "cursor-agent")]
    CursorAgent,
    Copilot,
}

impl WorkerKind {
    pub(crate) const fn as_str(self) -> &'static str {
        match self {
            Self::Grok => "grok",
            Self::Codex => "codex",
            Self::Pi => "pi",
            Self::Agy => "agy",
            Self::OpenCode => "opencode",
            Self::Gemini => "gemini",
            Self::CursorAgent => "cursor-agent",
            Self::Copilot => "copilot",
        }
    }

    pub(crate) const fn is_headless(self) -> bool {
        self.headless_result_source().is_some()
    }

    pub(crate) const fn headless_result_source(self) -> Option<&'static str> {
        match self {
            Self::Agy => Some("agy_headless_json"),
            Self::OpenCode => Some("opencode_headless_jsonl"),
            Self::Gemini => Some("gemini_headless_json"),
            Self::CursorAgent => Some("cursor_agent_headless_json"),
            Self::Copilot => Some("copilot_headless_jsonl"),
            Self::Grok | Self::Codex | Self::Pi => None,
        }
    }
}

impl Display for WorkerKind {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(self.as_str())
    }
}

impl FromStr for WorkerKind {
    type Err = anyhow::Error;

    fn from_str(value: &str) -> Result<Self> {
        match value.trim().to_ascii_lowercase().as_str() {
            "grok" => Ok(Self::Grok),
            "codex" => Ok(Self::Codex),
            "pi" => Ok(Self::Pi),
            "agy" => Ok(Self::Agy),
            "opencode" => Ok(Self::OpenCode),
            "gemini" => Ok(Self::Gemini),
            "cursor-agent" => Ok(Self::CursorAgent),
            "copilot" => Ok(Self::Copilot),
            other => bail!(
                "unsupported worker: {other}; expected 'grok', 'codex', 'pi', 'agy', 'opencode', 'gemini', 'cursor-agent', or 'copilot'"
            ),
        }
    }
}
