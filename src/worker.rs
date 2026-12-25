mod activity;
mod agy;
mod command;
mod launch_options;
pub(crate) mod opencode;
mod state;

pub(crate) use activity::*;
pub(crate) use agy::{agy_launch_args, build_agy_command};
pub(crate) use command::*;
pub(crate) use launch_options::*;
pub(crate) use state::*;

use crate::protocol::{ClientKind, WorkerKind};

#[cfg(test)]
mod tests;

pub(crate) fn validate_host_worker(
    client_kind: Option<ClientKind>,
    worker: WorkerKind,
) -> anyhow::Result<()> {
    if worker.is_headless() && client_kind != Some(ClientKind::Codex) {
        let name = if worker == WorkerKind::Agy {
            "AGY"
        } else {
            worker.as_str()
        };
        anyhow::bail!("{name} worker requires a recognized Codex host");
    }
    if client_kind == Some(ClientKind::Codex) && worker == WorkerKind::Codex {
        anyhow::bail!("Codex hosts can use Pi, OpenCode, or AGY workers, not a Codex worker");
    }
    Ok(())
}

pub(crate) fn validate_headless_create(
    worker: WorkerKind,
    prompt: Option<&str>,
    always_approve: bool,
) -> anyhow::Result<()> {
    if worker == WorkerKind::Agy {
        return agy::validate_agy_create(prompt, always_approve);
    }
    if worker == WorkerKind::OpenCode {
        if always_approve {
            anyhow::bail!("--always-approve is not supported for the OpenCode worker");
        }
        if prompt.is_none_or(|value| value.trim().is_empty()) {
            anyhow::bail!("OpenCode worker requires a non-empty --prompt");
        }
    }
    Ok(())
}
