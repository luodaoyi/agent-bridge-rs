use std::{fmt, str::FromStr};

use anyhow::{Result, bail};
use serde::{Deserialize, Serialize};

use super::HookDiagnostics;

#[derive(Clone, Copy, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(rename_all = "snake_case")]
pub(crate) enum LaunchEffort {
    Off,
    Minimal,
    Low,
    Medium,
    High,
    Xhigh,
    Max,
}

impl LaunchEffort {
    pub(crate) fn as_str(self) -> &'static str {
        match self {
            Self::Off => "off",
            Self::Minimal => "minimal",
            Self::Low => "low",
            Self::Medium => "medium",
            Self::High => "high",
            Self::Xhigh => "xhigh",
            Self::Max => "max",
        }
    }
}

impl fmt::Display for LaunchEffort {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(self.as_str())
    }
}

impl FromStr for LaunchEffort {
    type Err = anyhow::Error;

    fn from_str(value: &str) -> Result<Self> {
        match value {
            "off" => Ok(Self::Off),
            "minimal" => Ok(Self::Minimal),
            "low" => Ok(Self::Low),
            "medium" => Ok(Self::Medium),
            "high" => Ok(Self::High),
            "xhigh" => Ok(Self::Xhigh),
            "max" => Ok(Self::Max),
            _ => bail!(
                "unknown --effort '{value}'; expected off, minimal, low, medium, high, xhigh, or max"
            ),
        }
    }
}

#[derive(Clone, Debug, Default, Deserialize, Eq, PartialEq, Serialize)]
pub(crate) struct LaunchSelection {
    pub(crate) model: Option<String>,
    pub(crate) effort: Option<String>,
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize)]
pub(crate) struct LaunchReceipt {
    pub(crate) requested: LaunchSelection,
    pub(crate) applied: LaunchSelection,
    // None means no Worker evidence; argv does not establish effective values.
    pub(crate) effective: LaunchSelection,
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize)]
pub(crate) struct ServerInfo {
    pub(crate) version: String,
    #[serde(default, skip_serializing_if = "is_false")]
    pub(crate) launch_effort: bool,
    #[serde(default)]
    pub(crate) instance_id: String,
    pub(crate) executable_path: Option<String>,
    pub(crate) installed_version: Option<String>,
    #[serde(default)]
    pub(crate) upgrade_available: bool,
    pub(crate) process_id: u32,
    pub(crate) started_at_ms: u64,
    pub(crate) active_sessions: u32,
    pub(crate) web_url: Option<String>,
    pub(crate) stopping: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub(crate) hook_diagnostics: Option<HookDiagnostics>,
}

fn is_false(value: &bool) -> bool {
    !*value
}
