use std::time::Instant;

use anyhow::{Result, bail};

use crate::protocol::{
    HookActivity, ProgressKind, Request, ResponseEnvelope, ResponseResult, ServerInfo,
    SessionOutcome, SessionPhase, WaitCondition, WaitReason, WaitResult,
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

#[allow(clippy::too_many_arguments)]
fn wait_outcome_response(
    session: &str,
    condition: WaitCondition,
    timed_out: bool,
    stalled: bool,
    progress_revision: u64,
    runtime_restarted: Option<bool>,
    phase: SessionPhase,
    exit_code: Option<u32>,
    blocked_reason: Option<String>,
    wait_reason: Option<WaitReason>,
    last_progress_kind: Option<ProgressKind>,
    since_last_progress_ms: Option<u64>,
    tool_name: Option<String>,
    activity: Option<HookActivity>,
) -> ResponseEnvelope {
    ResponseEnvelope::success(
        "wait",
        ResponseResult::Wait(WaitResult {
            session: session.to_owned(),
            condition,
            satisfied: false,
            timed_out,
            stalled,
            progress_revision,
            runtime_restarted,
            phase,
            exit_code,
            blocked_reason,
            wait_reason,
            outcome: match wait_reason {
                Some(WaitReason::Stalled | WaitReason::ToolSilent) => Some(SessionOutcome::Stalled),
                Some(WaitReason::WallTimeout) => Some(SessionOutcome::WallTimeout),
                Some(WaitReason::RuntimeRestarted) => Some(SessionOutcome::RuntimeRestarted),
                _ => None,
            },
            result_turn: None,
            last_progress_kind,
            since_last_progress_ms,
            tool_name,
            activity,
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
    let mut last_progress_kind = initial_state.last_progress_kind;
    let mut last_tool_name = initial_state.tool_name.clone();
    let mut last_activity = Some(initial_state.activity);
    let mut last_phase = initial_state.phase;
    let mut last_exit_code = initial_state.exit_code;
    let mut last_blocked_reason = initial_state.waiting_reason.clone();
    let mut server_since_last_progress_ms: Option<u64> = None;
    let started_at = now();
    let mut last_progress_at = started_at;

    loop {
        let current = now();
        let slice_ms = match policy {
            WaitTimeoutPolicy::StallMs(limit) | WaitTimeoutPolicy::WallMs(limit) => {
                let (since, stalled) = match policy {
                    WaitTimeoutPolicy::StallMs(_) => (last_progress_at, true),
                    WaitTimeoutPolicy::WallMs(_) => (started_at, false),
                    WaitTimeoutPolicy::NoTimeout => unreachable!(),
                };
                let elapsed = current.saturating_duration_since(since).as_millis() as u64;
                if elapsed >= limit {
                    let local_since = current
                        .saturating_duration_since(last_progress_at)
                        .as_millis() as u64;
                    let since_last_progress_ms =
                        local_since.max(server_since_last_progress_ms.unwrap_or(0));
                    let wait_reason = if !stalled {
                        WaitReason::WallTimeout
                    } else if last_activity == Some(HookActivity::Working)
                        && last_tool_name.is_some()
                    {
                        WaitReason::ToolSilent
                    } else {
                        WaitReason::Stalled
                    };
                    return Ok(wait_outcome_response(
                        session,
                        condition,
                        true,
                        stalled,
                        last_progress_revision,
                        None,
                        last_phase,
                        last_exit_code,
                        last_blocked_reason,
                        Some(wait_reason),
                        last_progress_kind,
                        Some(since_last_progress_ms),
                        last_tool_name,
                        last_activity,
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
                    let since_last_progress_ms = now()
                        .saturating_duration_since(last_progress_at)
                        .as_millis() as u64;
                    return Ok(wait_outcome_response(
                        session,
                        condition,
                        false,
                        false,
                        last_progress_revision,
                        Some(true),
                        last_phase,
                        last_exit_code,
                        last_blocked_reason,
                        Some(WaitReason::RuntimeRestarted),
                        last_progress_kind,
                        Some(since_last_progress_ms),
                        last_tool_name,
                        last_activity,
                    ));
                }
                return Err(error);
            }
        };

        if !wait_resp.ok {
            if runtime_restarted_since(&mut call, &initial_runtime) {
                let since_last_progress_ms = now()
                    .saturating_duration_since(last_progress_at)
                    .as_millis() as u64;
                return Ok(wait_outcome_response(
                    session,
                    condition,
                    false,
                    false,
                    last_progress_revision,
                    Some(true),
                    last_phase,
                    last_exit_code,
                    last_blocked_reason,
                    Some(WaitReason::RuntimeRestarted),
                    last_progress_kind,
                    Some(since_last_progress_ms),
                    last_tool_name,
                    last_activity,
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
        if result.last_progress_kind.is_some() {
            last_progress_kind = result.last_progress_kind;
        }
        last_tool_name = result.tool_name.clone();
        if result.activity.is_some() {
            last_activity = result.activity;
        }
        if result.progress_revision > last_progress_revision {
            last_progress_revision = result.progress_revision;
            last_progress_at = now();
            server_since_last_progress_ms = result.since_last_progress_ms;
        } else if result.since_last_progress_ms.is_some() {
            server_since_last_progress_ms = result.since_last_progress_ms;
        }

        if !result.timed_out
            || result.satisfied
            || result.blocked_reason.is_some()
            || result.runtime_restarted == Some(true)
            || matches!(
                result.phase,
                SessionPhase::Exited | SessionPhase::Failed | SessionPhase::Stopped
            )
        {
            return Ok(wait_resp);
        }
    }
}
