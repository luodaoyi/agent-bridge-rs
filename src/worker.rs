mod activity;
mod agy;
mod command;
mod gemini;
mod launch_options;
mod state;

pub(crate) use activity::*;
pub(crate) use agy::agy_launch_args;
pub(crate) use command::*;
pub(crate) use gemini::build_gemini_command;
pub(crate) use launch_options::*;
pub(crate) use state::*;

use crate::protocol::{ClientKind, WorkerKind};

impl WorkerKind {
    pub(crate) const fn headless_result_source(self) -> Option<&'static str> {
        match self {
            Self::Agy => Some("agy_headless_json"),
            Self::Gemini => Some("gemini_headless_json"),
            _ => None,
        }
    }

    pub(crate) const fn is_headless(self) -> bool {
        self.headless_result_source().is_some()
    }
}

pub(crate) fn validate_host_worker(
    client_kind: Option<ClientKind>,
    worker: WorkerKind,
) -> anyhow::Result<()> {
    if worker.is_headless() && client_kind != Some(ClientKind::Codex) {
        let name = if worker == WorkerKind::Agy {
            "AGY"
        } else {
            "Gemini"
        };
        anyhow::bail!("{name} worker requires a recognized Codex host");
    }
    if client_kind == Some(ClientKind::Codex) && worker == WorkerKind::Codex {
        anyhow::bail!("Codex hosts can use Grok, Pi, AGY, or Gemini workers, not a Codex worker");
    }
    Ok(())
}

pub(crate) fn validate_headless_create(
    worker: WorkerKind,
    prompt: Option<&str>,
    always_approve: bool,
) -> anyhow::Result<()> {
    if worker.is_headless() {
        let name = if worker == WorkerKind::Agy {
            "AGY"
        } else {
            "Gemini"
        };
        if always_approve {
            anyhow::bail!("--always-approve is not supported for the {name} worker");
        }
        if prompt.is_none_or(|value| value.trim().is_empty()) {
            anyhow::bail!("{name} worker requires a non-empty --prompt");
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests;
