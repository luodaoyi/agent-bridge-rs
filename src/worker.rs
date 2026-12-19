mod activity;
mod agy;
mod command;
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
    if worker == WorkerKind::Agy && client_kind != Some(ClientKind::Codex) {
        anyhow::bail!("AGY worker requires a recognized Codex host");
    }
    if client_kind == Some(ClientKind::Codex) && worker == WorkerKind::Codex {
        anyhow::bail!("Codex hosts can use Grok, Pi, or AGY workers, not a Codex worker");
    }
    Ok(())
}

#[cfg(test)]
mod tests;
