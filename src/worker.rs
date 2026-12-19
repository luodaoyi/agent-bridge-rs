mod activity;
mod agy;
mod command;
pub(crate) mod copilot;
pub(crate) mod cursor_agent;
mod gemini;
mod launch_options;
pub(crate) mod opencode;
mod state;

pub(crate) use activity::*;
pub(crate) use agy::{agy_launch_args, validate_agy_create};
pub(crate) use command::*;
pub(crate) use gemini::build_gemini_command;
pub(crate) use launch_options::*;
pub(crate) use state::*;

use crate::protocol::{ClientKind, WorkerKind};

pub(crate) fn validate_host_worker(
    client_kind: Option<ClientKind>,
    worker: WorkerKind,
) -> anyhow::Result<()> {
    if worker.is_headless() && client_kind != Some(ClientKind::Codex) {
        let name = match worker {
            WorkerKind::Agy => "AGY",
            WorkerKind::Gemini => "Gemini",
            WorkerKind::Copilot => "Copilot",
            _ => worker.as_str(),
        };
        anyhow::bail!("{name} worker requires a recognized Codex host");
    }
    if client_kind == Some(ClientKind::Codex) && worker == WorkerKind::Codex {
        anyhow::bail!(
            "Codex hosts can use Grok, Pi, AGY, OpenCode, Gemini, Cursor Agent, or Copilot workers, not a Codex worker"
        );
    }
    Ok(())
}

pub(crate) fn validate_headless_create(
    worker: WorkerKind,
    prompt: Option<&str>,
    always_approve: bool,
) -> anyhow::Result<()> {
    if worker == WorkerKind::Agy {
        return validate_agy_create(prompt, always_approve);
    }
    if matches!(
        worker,
        WorkerKind::OpenCode | WorkerKind::Gemini | WorkerKind::CursorAgent | WorkerKind::Copilot
    ) {
        let name = match worker {
            WorkerKind::OpenCode => "OpenCode",
            WorkerKind::Gemini => "Gemini",
            WorkerKind::Copilot => "Copilot",
            _ => "Cursor Agent",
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
