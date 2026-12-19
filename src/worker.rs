mod activity;
mod agy;
mod command;
mod launch_options;
pub(crate) mod qoder;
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
        let name = if worker == WorkerKind::Agy {
            "AGY"
        } else {
            "Qoder CLI"
        };
        anyhow::bail!("{name} worker requires a recognized Codex host");
    }
    if client_kind == Some(ClientKind::Codex) && worker == WorkerKind::Codex {
        anyhow::bail!(
            "Codex hosts can use Grok, Pi, AGY, or Qoder CLI workers, not a Codex worker"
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
    if worker == WorkerKind::Qoder {
        if always_approve {
            anyhow::bail!("--always-approve is not supported for the Qoder CLI worker");
        }
        if let Some(text) = prompt.filter(|value| !value.trim().is_empty()) {
            if text.trim_start().starts_with('/') {
                anyhow::bail!("Qoder CLI worker does not accept native slash commands");
            }
        } else {
            anyhow::bail!("Qoder CLI worker requires a non-empty --prompt");
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests;
