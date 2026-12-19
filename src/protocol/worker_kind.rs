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
    Gemini,
}

impl WorkerKind {
    pub(crate) const fn as_str(self) -> &'static str {
        match self {
            Self::Grok => "grok",
            Self::Codex => "codex",
            Self::Pi => "pi",
            Self::Gemini => "gemini",
            Self::Agy => "agy",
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
            "gemini" => Ok(Self::Gemini),
            "agy" => Ok(Self::Agy),
            other => bail!(
                "unsupported worker: {other}; expected 'grok', 'codex', 'pi', 'agy', or 'gemini'"
            ),
        }
    }
}
