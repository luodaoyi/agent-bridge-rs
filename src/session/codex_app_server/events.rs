use std::{io::Write, num::NonZeroU32, path::Path};

use anyhow::{Context, Result};
use serde_json::Value;

use super::{
    driver::{CodexAppServerControl, INIT_REQUEST_ID, THREAD_START_REQUEST_ID},
    protocol::{
        IncomingMessage, ItemInfo, extract_item_info, extract_last_agent_message_from_turn,
        extract_thread_start, extract_turn_id, extract_turn_status_and_error,
        format_approval_prompt, format_tool_started, normalize_terminal_newlines,
        parse_server_request, request_id_matches,
    },
};
use crate::{
    protocol::{HookActivity, HookEventKind, ProgressKind, SessionPhase},
    session::{Session, now_millis, record_error, record_progress, set_phase},
};

pub(super) fn handle_incoming_message(
    session: &Session,
    control: &CodexAppServerControl,
    message: IncomingMessage,
) {
    match message {
        IncomingMessage::Response { id, result } => {
            if request_id_matches(&id, INIT_REQUEST_ID) {
                control.handshake.complete_init(Ok(()));
                return;
            }
            if request_id_matches(&id, THREAD_START_REQUEST_ID) {
                control
                    .handshake
                    .complete_thread(extract_thread_start(&result).map_err(|e| e.to_string()));
                return;
            }
            if let Ok(mut rt) = control.runtime.lock()
                && rt
                    .starting_turn_request_id
                    .is_some_and(|pending| request_id_matches(&id, pending))
            {
                rt.starting_turn_request_id = None;
                if let Some(turn_id) = extract_turn_id(&result)
                    && rt.active_turn_id.is_none()
                {
                    rt.active_turn_id = Some(turn_id);
                }
            }
        }
        IncomingMessage::ErrorResponse { id, code, message } => {
            if request_id_matches(&id, INIT_REQUEST_ID) {
                control
                    .handshake
                    .complete_init(Err(format!("{message} (code {code})")));
                return;
            }
            if request_id_matches(&id, THREAD_START_REQUEST_ID) {
                control
                    .handshake
                    .complete_thread(Err(format!("{message} (code {code})")));
                return;
            }
            let was_starting_turn = control
                .runtime
                .lock()
                .ok()
                .map(|mut rt| {
                    if rt
                        .starting_turn_request_id
                        .is_some_and(|pending| request_id_matches(&id, pending))
                    {
                        rt.starting_turn_request_id = None;
                        rt.active_turn_id = None;
                        rt.clear_turn_buffers();
                        true
                    } else {
                        false
                    }
                })
                .unwrap_or(false);
            session.append_output(
                format!("\x1b[31merror ({code}): {message}\x1b[0m\r\n").into_bytes(),
            );
            if was_starting_turn {
                if let Ok(mut inner) = session.inner.lock() {
                    let now = now_millis();
                    record_error(&mut inner, format!("turn/start failed ({code}): {message}"));
                    inner.hook.activity = HookActivity::Done;
                    inner.hook.turn_end = Some(HookEventKind::StopFailure);
                    inner.hook.result_turn = None;
                    inner.title = Some("Ready | Codex".to_owned());
                    set_phase(&mut inner, SessionPhase::Idle, now);
                    record_progress(&mut inner, ProgressKind::TurnCompleted, now);
                }
                session.signal_changed();
            }
        }
        IncomingMessage::ServerRequest { id, method, params } => {
            handle_server_request(session, control, id, method, &params);
        }
        IncomingMessage::Notification { method, params } => {
            handle_notification(session, control, &method, &params);
        }
    }
}

fn handle_server_request(
    session: &Session,
    control: &CodexAppServerControl,
    id: Value,
    method: String,
    params: &Value,
) {
    let (pending, reason, is_permission) = parse_server_request(id, method.clone(), params);
    if let Ok(mut rt) = control.runtime.lock() {
        rt.pending_request = Some(pending);
    }
    session.append_output(format_approval_prompt(&method, params).into_bytes());
    if let Ok(mut inner) = session.inner.lock() {
        let now = now_millis();
        inner.hook.activity = HookActivity::Waiting;
        inner.hook.permission_waiting = is_permission;
        inner.hook.waiting_reason = Some(reason);
        set_phase(&mut inner, SessionPhase::Running, now);
        record_progress(&mut inner, ProgressKind::WaitingForInput, now);
        inner.updated_at_ms = now;
    }
    session.signal_changed();
}

fn handle_notification(
    session: &Session,
    control: &CodexAppServerControl,
    method: &str,
    params: &Value,
) {
    match method {
        "turn/started" => {
            if let Ok(mut rt) = control.runtime.lock() {
                rt.starting_turn_request_id = None;
                rt.active_turn_id = extract_turn_id(params);
                rt.clear_turn_buffers();
            }
            if let Ok(mut inner) = session.inner.lock() {
                let now = now_millis();
                set_phase(&mut inner, SessionPhase::Running, now);
                inner.hook.activity = HookActivity::Working;
                inner.hook.tool_name = None;
                inner.hook.active_tools.clear();
                inner.hook.waiting_reason = None;
                inner.hook.permission_waiting = false;
                inner.hook.turn_end = None;
                inner.hook.result_turn = None;
                inner.title = Some("Thinking | Codex".to_owned());
                record_progress(&mut inner, ProgressKind::TurnStarted, now);
                inner.updated_at_ms = now;
            }
            session.signal_changed();
        }
        "item/started" => {
            let Some(info) = params.get("item").and_then(extract_item_info) else {
                return;
            };
            match info {
                ItemInfo::Tool { item_id, label } => {
                    session.append_output(format_tool_started(&label).into_bytes());
                    if let Ok(mut inner) = session.inner.lock() {
                        let now = now_millis();
                        inner.hook.active_tools.push((item_id, Some(label)));
                        inner.hook.tool_name = inner
                            .hook
                            .active_tools
                            .last()
                            .and_then(|(_, name)| name.clone());
                        record_progress(&mut inner, ProgressKind::ToolStarted, now);
                        inner.updated_at_ms = now;
                    }
                    session.signal_changed();
                }
                ItemInfo::AgentMessage { .. } => {
                    if let Ok(mut rt) = control.runtime.lock() {
                        rt.current_item_had_delta = false;
                    }
                }
                _ => {}
            }
        }
        "item/agentMessage/delta" => {
            let Some(delta) = params.get("delta").and_then(Value::as_str) else {
                return;
            };
            if delta.is_empty() {
                return;
            }
            if let Ok(mut rt) = control.runtime.lock() {
                rt.current_item_had_delta = true;
                rt.current_turn_delta_buf.push_str(delta);
            }
            session.append_output(normalize_terminal_newlines(delta).into_bytes());
            if let Ok(mut inner) = session.inner.lock() {
                let now = now_millis();
                record_progress(&mut inner, ProgressKind::TextDelta, now);
                inner.updated_at_ms = now;
            }
            session.signal_changed();
        }
        "item/commandExecution/outputDelta" | "item/fileChange/outputDelta" => {
            let Some(delta) = params.get("delta").and_then(Value::as_str) else {
                return;
            };
            if delta.is_empty() {
                return;
            }
            session.append_output(normalize_terminal_newlines(delta).into_bytes());
            if let Ok(mut inner) = session.inner.lock() {
                let now = now_millis();
                record_progress(&mut inner, ProgressKind::ToolOutput, now);
                inner.updated_at_ms = now;
            }
            session.signal_changed();
        }
        "item/reasoning/summaryTextDelta" | "item/reasoning/textDelta" => {
            if let Ok(mut inner) = session.inner.lock() {
                let now = now_millis();
                record_progress(&mut inner, ProgressKind::ThinkingDelta, now);
                inner.updated_at_ms = now;
            }
            session.signal_changed();
        }
        "item/completed" => handle_item_completed(session, control, params),
        "turn/completed" => handle_turn_completed(session, control, params),
        "error" => {
            let will_retry = params
                .get("willRetry")
                .and_then(Value::as_bool)
                .unwrap_or(false);
            let message = params
                .get("error")
                .and_then(|e| e.get("message"))
                .and_then(Value::as_str)
                .unwrap_or("Codex app-server error");
            let prefix = if will_retry {
                "warning (retrying)"
            } else {
                "error"
            };
            session.append_output(format!("\x1b[31m{prefix}: {message}\x1b[0m\r\n").into_bytes());
        }
        _ => {}
    }
}

fn handle_item_completed(session: &Session, control: &CodexAppServerControl, params: &Value) {
    let Some(info) = params.get("item").and_then(extract_item_info) else {
        return;
    };
    match info {
        ItemInfo::AgentMessage { text } => {
            let had_delta = control
                .runtime
                .lock()
                .ok()
                .map(|mut rt| {
                    if let Some(ref value) = text
                        && !value.trim().is_empty()
                    {
                        rt.current_turn_final_message = Some(value.clone());
                    }
                    let had = rt.current_item_had_delta;
                    rt.current_item_had_delta = false;
                    had
                })
                .unwrap_or(false);
            if let Some(value) = text
                && !value.is_empty()
            {
                if !had_delta {
                    session.append_output(normalize_terminal_newlines(&value).into_bytes());
                }
                session.append_output(b"\r\n".to_vec());
            }
        }
        ItemInfo::Tool { item_id, .. } => {
            if let Ok(mut inner) = session.inner.lock() {
                let now = now_millis();
                if let Some(id) = item_id.as_deref() {
                    if let Some(pos) = inner
                        .hook
                        .active_tools
                        .iter()
                        .rposition(|(active_id, _)| active_id.as_deref() == Some(id))
                    {
                        inner.hook.active_tools.remove(pos);
                    }
                } else {
                    inner.hook.active_tools.pop();
                }
                inner.hook.tool_name = inner
                    .hook
                    .active_tools
                    .last()
                    .and_then(|(_, name)| name.clone());
                record_progress(&mut inner, ProgressKind::ToolFinished, now);
                inner.updated_at_ms = now;
            }
            session.signal_changed();
        }
        _ => {}
    }
}

fn handle_turn_completed(session: &Session, control: &CodexAppServerControl, params: &Value) {
    let (status, error_message) = extract_turn_status_and_error(params);
    let fallback_text = extract_last_agent_message_from_turn(params);
    let (written_turn, end_kind) = match status.as_deref() {
        Some("completed") => {
            let (turn_number, final_text) = control
                .runtime
                .lock()
                .ok()
                .map(|mut rt| {
                    rt.active_turn_id = None;
                    rt.starting_turn_request_id = None;
                    rt.pending_request = None;
                    let text = rt
                        .current_turn_final_message
                        .take()
                        .filter(|s| !s.trim().is_empty())
                        .or(fallback_text)
                        .or_else(|| {
                            (!rt.current_turn_delta_buf.trim().is_empty())
                                .then(|| std::mem::take(&mut rt.current_turn_delta_buf))
                        });
                    rt.clear_turn_buffers();
                    let number = rt.next_turn_number;
                    if text.is_some() {
                        rt.next_turn_number = rt.next_turn_number.saturating_add(1);
                    }
                    (number, text)
                })
                .unwrap_or((1, None));
            let saved = match (final_text, session.turns_dir.as_deref()) {
                (Some(text), Some(dir)) => persist_turn_file(dir, turn_number, &text).ok(),
                _ => None,
            };
            (saved, HookEventKind::Stop)
        }
        Some("interrupted") => {
            if let Ok(mut rt) = control.runtime.lock() {
                rt.active_turn_id = None;
                rt.starting_turn_request_id = None;
                rt.pending_request = None;
                rt.clear_turn_buffers();
            }
            (None, HookEventKind::Interrupt)
        }
        _ => {
            if let Ok(mut rt) = control.runtime.lock() {
                rt.active_turn_id = None;
                rt.starting_turn_request_id = None;
                rt.pending_request = None;
                rt.clear_turn_buffers();
            }
            let detail = error_message.as_deref().unwrap_or("turn failed");
            session.append_output(
                format!(
                    "\x1b[31mturn failed: {}\x1b[0m\r\n",
                    normalize_terminal_newlines(detail)
                )
                .into_bytes(),
            );
            (None, HookEventKind::StopFailure)
        }
    };

    if let Ok(mut inner) = session.inner.lock() {
        let now = now_millis();
        inner.hook.activity = HookActivity::Done;
        inner.hook.tool_name = None;
        inner.hook.active_tools.clear();
        inner.hook.waiting_reason = None;
        inner.hook.permission_waiting = false;
        inner.hook.turn_end = Some(end_kind);
        inner.hook.result_turn = written_turn;
        if let Some(turn) = written_turn {
            inner.hook.last_result_turn = Some(turn);
        }
        inner.hook.last_event = Some(end_kind);
        inner.hook.last_event_at_ms = Some(now);
        inner.title = Some("Ready | Codex".to_owned());
        set_phase(&mut inner, SessionPhase::Idle, now);
        record_progress(&mut inner, ProgressKind::TurnCompleted, now);
        inner.updated_at_ms = now;
    }
    session.signal_changed();
}

fn persist_turn_file(dir: &Path, turn: u32, text: &str) -> Result<NonZeroU32> {
    let valid_turn = NonZeroU32::new(turn).context("turn number must be at least 1")?;
    let mut file = tempfile::NamedTempFile::new_in(dir)?;
    file.write_all(text.as_bytes())?;
    file.persist_noclobber(dir.join(format!("turn-{turn}.txt")))?;
    Ok(valid_turn)
}
