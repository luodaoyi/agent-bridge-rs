mod activity;
mod agy;
mod command;
pub(crate) mod cursor_agent;
mod launch_options;
mod state;

pub(crate) use activity::*;
pub(crate) use agy::{agy_launch_args, validate_agy_create};
pub(crate) use command::*;
pub(crate) use launch_options::*;
pub(crate) use state::*;

use crate::protocol::{ClientKind, WorkerKind};

pub(crate) fn validate_host_worker(
    client_kind: Option<ClientKind>,
    worker: WorkerKind,
) -> anyhow::Result<()> {
    if worker.is_headless() && client_kind != Some(ClientKind::Codex) {
        anyhow::bail!("{worker} worker requires a recognized Codex host");
    }
    if client_kind == Some(ClientKind::Codex) && worker == WorkerKind::Codex {
        anyhow::bail!(
            "Codex hosts can use Grok, Pi, AGY, or Cursor Agent workers, not a Codex worker"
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
    if worker == WorkerKind::CursorAgent {
        if always_approve {
            anyhow::bail!("--always-approve is not supported for the Cursor Agent worker");
        }
        if prompt.is_none_or(|value| value.trim().is_empty()) {
            anyhow::bail!("Cursor Agent worker requires a non-empty --prompt");
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests;
