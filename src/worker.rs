mod activity;
mod agy;
pub(crate) mod codex_app_server;
mod command;
pub(crate) mod dsh;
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
    if worker == WorkerKind::Dsh
        && !matches!(client_kind, Some(ClientKind::Agy | ClientKind::Codex))
    {
        anyhow::bail!("DSH worker requires a recognized AGY or Codex host");
    }
    if matches!(worker, WorkerKind::OpenCode | WorkerKind::Agy)
        && client_kind != Some(ClientKind::Codex)
    {
        let name = if worker == WorkerKind::Agy {
            "AGY"
        } else {
            worker.as_str()
        };
        anyhow::bail!("{name} worker requires a recognized Codex host");
    }
    if client_kind == Some(ClientKind::Codex) && worker == WorkerKind::Codex {
        anyhow::bail!("Codex hosts can use Pi, OpenCode, AGY, or DSH workers, not a Codex worker");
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
    if matches!(worker, WorkerKind::OpenCode | WorkerKind::Dsh) {
        let name = if worker == WorkerKind::Dsh {
            "DSH"
        } else {
            "OpenCode"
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
