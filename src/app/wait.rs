use std::time::Instant;

use anyhow::{Result, bail};

use crate::protocol::{
    Request, ResponseEnvelope, ResponseResult, ServerInfo, SessionPhase, WaitCondition, WaitResult,
};
use crate::transport;

use super::WaitTimeoutPolicy;

pub(super) const DEFAULT_STALL_TIMEOUT_MS: u64 = 300_000;
pub(super) const WAIT_SLICE_MS: u64 = 30_000;

#[derive(Clone, Debug, Eq, PartialEq)]
struct RuntimeIdentity {
    instance_id: String,
    process_id: u32,
    started_at_ms: u64,
}

impl From<&ServerInfo> for RuntimeIdentity {
    fn from(info: &ServerInfo) -> Self {
        Self {
            instance_id: info.instance_id.clone(),
            process_id: info.process_id,
            started_at_ms: info.started_at_ms,
        }
    }
}

fn runtime_restarted_since<F>(call: &mut F, initial_runtime: &RuntimeIdentity) -> bool
where
    F: FnMut(Request, bool) -> Result<ResponseEnvelope>,
{
    matches!(
        call(Request::ServerStatus, false),
        Ok(ResponseEnvelope {
            ok: true,
            result: Some(ResponseResult::ServerInfo(ref info)),
            ..
        }) if RuntimeIdentity::from(info) != *initial_runtime
    )
}

fn runtime_restarted_response(
    session: &str,
    condition: WaitCondition,
    progress_revision: u64,
    phase: SessionPhase,
    exit_code: Option<u32>,
    blocked_reason: Option<String>,
) -> ResponseEnvelope {
    ResponseEnvelope::success(
        "wait",
        ResponseResult::Wait(WaitResult {
            session: session.to_owned(),
            condition,
            satisfied: false,
            timed_out: false,
            stalled: false,
            progress_revision,
            runtime_restarted: Some(true),
            phase,
            exit_code,
            blocked_reason,
        }),
    )
}

pub(super) fn execute_wait(
    session: &str,
    condition: WaitCondition,
    policy: WaitTimeoutPolicy,
) -> Result<ResponseEnvelope> {
    execute_wait_with(session, condition, policy, transport::call, Instant::now)
}

pub(super) fn execute_wait_with<F, N>(
    session: &str,
    condition: WaitCondition,
    policy: WaitTimeoutPolicy,
    mut call: F,
    mut now: N,
) -> Result<ResponseEnvelope>
where
    F: FnMut(Request, bool) -> Result<ResponseEnvelope>,
    N: FnMut() -> Instant,
{
    let status_resp = call(Request::ServerStatus, true)?;
    if !status_resp.ok {
        return Ok(status_resp);
    }
    let initial_runtime = match status_resp.result {
        Some(ResponseResult::ServerInfo(ref info)) => RuntimeIdentity::from(info),
        _ => bail!("runtime returned unexpected response to server_status"),
    };

    let show_resp = call(
        Request::Show {
            session: session.to_owned(),
        },
        false,
    )?;
    if !show_resp.ok {
        return Ok(show_resp);
    }
    let initial_state = match show_resp.result {
        Some(ResponseResult::Session(ref state)) => state,
        _ => bail!("runtime returned unexpected response to show"),
    };

    let mut last_progress_revision = initial_state.progress_revision;
    let mut last_phase = initial_state.phase;
    let mut last_exit_code = initial_state.exit_code;
    let mut last_blocked_reason = initial_state.waiting_reason.clone();
    let started_at = now();
    let mut last_progress_at = started_at;

    loop {
        let current = now();
        let slice_ms = match policy {
            WaitTimeoutPolicy::StallMs(limit) => {
                let elapsed = current
                    .saturating_duration_since(last_progress_at)
                    .as_millis() as u64;
                if elapsed >= limit {
                    return Ok(ResponseEnvelope::success(
                        "wait",
                        ResponseResult::Wait(WaitResult {
                            session: session.to_owned(),
                            condition,
                            satisfied: false,
                            timed_out: true,
                            stalled: true,
                            progress_revision: last_progress_revision,
                            runtime_restarted: None,
                            phase: last_phase,
                            exit_code: last_exit_code,
                            blocked_reason: last_blocked_reason,
                        }),
                    ));
                }
                WAIT_SLICE_MS.min(limit - elapsed).max(1)
            }
            WaitTimeoutPolicy::WallMs(limit) => {
                let elapsed = current.saturating_duration_since(started_at).as_millis() as u64;
                if elapsed >= limit {
                    return Ok(ResponseEnvelope::success(
                        "wait",
                        ResponseResult::Wait(WaitResult {
                            session: session.to_owned(),
                            condition,
                            satisfied: false,
                            timed_out: true,
                            stalled: false,
                            progress_revision: last_progress_revision,
                            runtime_restarted: None,
                            phase: last_phase,
                            exit_code: last_exit_code,
                            blocked_reason: last_blocked_reason,
                        }),
                    ));
                }
                WAIT_SLICE_MS.min(limit - elapsed).max(1)
            }
            WaitTimeoutPolicy::NoTimeout => WAIT_SLICE_MS,
        };

        let wait_resp = match call(
            Request::Wait {
                session: session.to_owned(),
                for_condition: condition,
                timeout_ms: Some(slice_ms),
            },
            false,
        ) {
            Ok(resp) => resp,
            Err(error) => {
                if runtime_restarted_since(&mut call, &initial_runtime) {
                    return Ok(runtime_restarted_response(
                        session,
                        condition,
                        last_progress_revision,
                        last_phase,
                        last_exit_code,
                        last_blocked_reason,
                    ));
                }
                return Err(error);
            }
        };

        if !wait_resp.ok {
            if runtime_restarted_since(&mut call, &initial_runtime) {
                return Ok(runtime_restarted_response(
                    session,
                    condition,
                    last_progress_revision,
                    last_phase,
                    last_exit_code,
                    last_blocked_reason,
                ));
            }
            return Ok(wait_resp);
        }

        let Some(ResponseResult::Wait(ref result)) = wait_resp.result else {
            return Ok(wait_resp);
        };

        last_phase = result.phase;
        last_exit_code = result.exit_code;
        last_blocked_reason = result.blocked_reason.clone();
        if result.progress_revision > last_progress_revision {
            last_progress_revision = result.progress_revision;
            last_progress_at = now();
        }

        if result.satisfied
            || result.blocked_reason.is_some()
            || result.runtime_restarted == Some(true)
            || matches!(result.phase, SessionPhase::Exited | SessionPhase::Failed)
        {
            return Ok(wait_resp);
        }
    }
}
