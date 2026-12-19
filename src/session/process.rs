#[cfg(unix)]
mod unix;
#[cfg(windows)]
mod windows_job;
#[cfg(windows)]
mod windows_launch;

#[cfg(unix)]
pub(super) use unix::*;
#[cfg(windows)]
pub(super) use windows_job::{WindowsJob, process_alive, terminate_windows_process};
#[cfg(windows)]
pub(crate) use windows_launch::run_windows_job_child;
#[cfg(windows)]
pub(super) use windows_launch::*;

use std::time::Duration;

use super::TERMINATION_GRACE_MIN_MS;

#[cfg(not(windows))]
pub(super) fn build_unix_worker_command(
    config: &super::LaunchConfig,
    provider_session_id: &str,
    state_dir: Option<&std::path::Path>,
) -> anyhow::Result<portable_pty::CommandBuilder> {
    use super::{WorkerKind, headless, worker};
    if config.worker.is_headless() {
        return headless::wrap(config);
    }
    let mut command = worker::build_worker_command(
        config.worker,
        &config.bin,
        &config.cwd,
        None,
        config
            .launch
            .as_ref()
            .map_or(config.model.as_deref(), worker::WorkerLaunch::model),
        config.always_approve,
        config.sandbox,
        config.dangerously_bypass,
        provider_session_id,
        state_dir,
    )?;
    if let Some(launch) = config.launch.as_ref() {
        launch.apply(&mut command);
    }
    if let Some(prompt) = config.prompt.as_deref() {
        command.arg(prompt);
    }
    if let Some(policy) = config.pi_policy.as_ref() {
        worker::apply_pi_policy(&mut command, policy.path())?;
    }
    if let Some(dir) = config.pi_turns_dir.as_deref() {
        command.env("AGENT_BRIDGE_TURNS_DIR", dir.as_os_str());
    }
    Ok(command)
}

/// Highest Unix process-group signal already sent for this session.
#[derive(Clone, Copy, Debug, Default, Eq, Ord, PartialEq, PartialOrd)]
pub(super) enum TerminationLevel {
    #[default]
    None,
    Hup,
    Term,
    Kill,
}

/// Result of a liveness probe of the owned process scope.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub(super) enum ScopeAlive {
    /// The whole owned process scope is verifiably gone.
    Gone,
    /// The owned process scope is still alive.
    Alive,
    /// Liveness could not be verified (lock poisoned, or Windows could not
    /// open the process). Never treated as `Gone`.
    Unknown,
}

/// Session-level classification of the owned process scope for escalation.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub(super) enum ScopeState {
    /// Session terminal or the whole owned scope verifiably gone.
    Gone,
    /// The owned scope is still alive.
    Alive,
    /// Cannot verify (probe inconclusive or no retained pid).
    Unknown,
}

pub(super) enum EscalationResult {
    /// The process is verified terminated (waiter observed its exit).
    Done,
    /// The absolute deadline passed with the process still live.
    Timeout,
    /// Sending the termination signal failed.
    Failed(String),
}

/// Escalation milestone inside a close budget: `fraction` of the budget, but
/// never sooner than the minimum grace so a graceful child is not
/// force-killed prematurely.
pub(super) fn escalation_milestone(
    budget: Duration,
    fraction_numerator: u64,
    fraction_denominator: u64,
) -> Duration {
    budget
        .mul_f64(fraction_numerator as f64 / fraction_denominator as f64)
        .max(Duration::from_millis(TERMINATION_GRACE_MIN_MS))
}
