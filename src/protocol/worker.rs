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
    Codex,
    Pi,
    #[serde(rename = "opencode")]
    OpenCode,
    Gemini,
}

impl WorkerKind {
    pub(crate) const fn as_str(self) -> &'static str {
        match self {
            Self::Codex => "codex",
            Self::Pi => "pi",
            Self::OpenCode => "opencode",
            Self::Gemini => "gemini",
        }
    }

    pub(crate) const fn is_headless(self) -> bool {
        self.headless_result_source().is_some()
    }

    pub(crate) const fn headless_result_source(self) -> Option<&'static str> {
        match self {
            Self::OpenCode => Some("opencode_headless_jsonl"),
            Self::Gemini => Some("gemini_headless_json"),
            Self::Codex | Self::Pi => None,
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
            "codex" => Ok(Self::Codex),
            "pi" => Ok(Self::Pi),
            "opencode" => Ok(Self::OpenCode),
            "gemini" => Ok(Self::Gemini),
            other => bail!(
                "unsupported worker: {other}; expected 'codex', 'pi', 'opencode', or 'gemini'"
            ),
        }
    }
}
