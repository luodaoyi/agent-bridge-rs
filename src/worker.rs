mod activity;
mod command;
mod launch_options;
mod state;

pub(crate) use activity::*;
pub(crate) use command::*;
pub(crate) use launch_options::*;
pub(crate) use state::*;

use crate::protocol::{ClientKind, WorkerKind};

pub(crate) fn validate_host_worker(
    client_kind: Option<ClientKind>,
    worker: WorkerKind,
) -> anyhow::Result<()> {
    if client_kind == Some(ClientKind::Codex) && worker == WorkerKind::Codex {
        anyhow::bail!("Codex hosts can use Grok or Pi workers, not a Codex worker");
    }
    Ok(())
}

#[cfg(test)]
mod tests;
