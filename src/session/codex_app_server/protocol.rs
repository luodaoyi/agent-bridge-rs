use anyhow::{Result, bail};
use serde_json::{Map, Value, json};

pub(crate) const MAX_APP_SERVER_PROMPT_BYTES: usize = 512 * 1024;
const PREVIEW_MAX_CHARS: usize = 200;

#[derive(Debug, Clone, Eq, PartialEq)]
pub(crate) struct PendingServerRequest {
    pub(crate) id: Value,
    pub(crate) method: String,
    pub(crate) question_ids: Vec<String>,
}

#[derive(Debug, Clone, Copy, Eq, PartialEq)]
pub(crate) enum ApprovalChoice {
    Accept,
    AcceptForSession,
    Decline,
    Cancel,
}

#[derive(Debug, Clone, Eq, PartialEq)]
pub(crate) enum IncomingMessage {
    Response {
        id: Value,
        result: Value,
    },
    ErrorResponse {
        id: Value,
        code: i64,
        message: String,
    },
    ServerRequest {
        id: Value,
        method: String,
        params: Value,
    },
    Notification {
        method: String,
        params: Value,
    },
}

#[derive(Debug, Clone, Eq, PartialEq)]
pub(crate) struct ThreadStartInfo {
    pub(crate) thread_id: String,
    pub(crate) effective_model: Option<String>,
    pub(crate) effective_effort: Option<String>,
}

#[derive(Debug, Clone, Eq, PartialEq)]
pub(crate) enum ItemInfo {
    Tool {
        item_id: Option<String>,
        label: String,
    },
    AgentMessage {
        text: Option<String>,
    },
    Reasoning,
    Other,
}

pub(crate) fn build_initialize_request(id: u64, version: &str) -> String {
    json!({
        "id": id,
        "method": "initialize",
        "params": {
            "clientInfo": {
                "name": "agent-bridge",
                "version": version,
            }
        }
    })
    .to_string()
}

pub(crate) fn build_initialized_notification() -> String {
    json!({ "method": "initialized" }).to_string()
}

pub(crate) fn build_thread_start_request(
    id: u64,
    cwd: &str,
    model: Option<&str>,
    approval_policy: Option<&str>,
    sandbox: Option<&str>,
) -> String {
    let mut params = Map::new();
    params.insert("cwd".to_owned(), Value::String(cwd.to_owned()));
    if let Some(model) = model {
        params.insert("model".to_owned(), Value::String(model.to_owned()));
    }
    if let Some(policy) = approval_policy {
        params.insert(
            "approvalPolicy".to_owned(),
            Value::String(policy.to_owned()),
        );
    }
    if let Some(sandbox) = sandbox {
        params.insert("sandbox".to_owned(), Value::String(sandbox.to_owned()));
    }
    json!({
        "id": id,
        "method": "thread/start",
        "params": Value::Object(params),
    })
    .to_string()
}

pub(crate) fn build_turn_start_request(
    id: u64,
    thread_id: &str,
    prompt: &str,
    effort: Option<&str>,
) -> String {
    let mut params = Map::new();
    params.insert("threadId".to_owned(), Value::String(thread_id.to_owned()));
    params.insert(
        "input".to_owned(),
        json!([{
            "type": "text",
            "text": prompt,
        }]),
    );
    if let Some(effort) = effort {
        params.insert("effort".to_owned(), Value::String(effort.to_owned()));
    }
    json!({
        "id": id,
        "method": "turn/start",
        "params": Value::Object(params),
    })
    .to_string()
}

pub(crate) fn build_turn_interrupt_request(id: u64, thread_id: &str, turn_id: &str) -> String {
    json!({
        "id": id,
        "method": "turn/interrupt",
        "params": {
            "threadId": thread_id,
            "turnId": turn_id,
        }
    })
    .to_string()
}

pub(crate) fn parse_approval_choice(input: &str) -> Option<ApprovalChoice> {
    match input.trim().to_ascii_lowercase().as_str() {
        "y" | "yes" | "approve" | "accept" | "allow" | "1" => Some(ApprovalChoice::Accept),
        "always" | "session" | "accept_for_session" | "acceptforsession" | "accept-for-session" => {
            Some(ApprovalChoice::AcceptForSession)
        }
        "n" | "no" | "decline" | "deny" | "reject" => Some(ApprovalChoice::Decline),
        "cancel" | "abort" => Some(ApprovalChoice::Cancel),
        _ => None,
    }
}

pub(crate) fn parse_server_request(
    id: Value,
    method: String,
    params: &Value,
) -> (PendingServerRequest, String, bool) {
    let mut question_ids = Vec::new();
    let (reason, is_permission) = match method.as_str() {
        "item/commandExecution/requestApproval" | "execCommandApproval" => {
            ("codex-approval-command".to_owned(), true)
        }
        "item/fileChange/requestApproval" | "applyPatchApproval" => {
            ("codex-approval-file-change".to_owned(), true)
        }
        "item/permissions/requestApproval" => ("codex-approval-permissions".to_owned(), true),
        "item/tool/requestUserInput" => {
            if let Some(questions) = params.get("questions").and_then(Value::as_array) {
                for q in questions {
                    if let Some(qid) = q.get("id").and_then(Value::as_str) {
                        question_ids.push(qid.to_owned());
                    }
                }
            }
            ("codex-user-input".to_owned(), false)
        }
        "mcpServer/elicitation/request" => ("codex-mcp-elicitation".to_owned(), true),
        other => (format!("codex-request:{other}"), false),
    };
    (
        PendingServerRequest {
            id,
            method,
            question_ids,
        },
        reason,
        is_permission,
    )
}

pub(crate) fn build_server_request_response(
    pending: &PendingServerRequest,
    user_input: &str,
) -> Result<String> {
    match pending.method.as_str() {
        "item/commandExecution/requestApproval" | "item/fileChange/requestApproval" => {
            let Some(choice) = parse_approval_choice(user_input) else {
                bail!(
                    "pending Codex approval ({}) expects one of: accept/yes/y, session/always, decline/no/n, or cancel",
                    pending.method
                );
            };
            let decision = match choice {
                ApprovalChoice::Accept => "accept",
                ApprovalChoice::AcceptForSession => "acceptForSession",
                ApprovalChoice::Decline => "decline",
                ApprovalChoice::Cancel => "cancel",
            };
            Ok(json!({
                "id": pending.id,
                "result": { "decision": decision },
            })
            .to_string())
        }
        "execCommandApproval" | "applyPatchApproval" => {
            let Some(choice) = parse_approval_choice(user_input) else {
                bail!(
                    "pending Codex approval ({}) expects one of: accept/yes/y, decline/no/n, or cancel",
                    pending.method
                );
            };
            let decision = match choice {
                ApprovalChoice::Accept | ApprovalChoice::AcceptForSession => "approved",
                ApprovalChoice::Decline => "denied",
                ApprovalChoice::Cancel => "abort",
            };
            Ok(json!({
                "id": pending.id,
                "result": { "decision": decision },
            })
            .to_string())
        }
        "item/tool/requestUserInput" => {
            if let Ok(Value::Object(map)) = serde_json::from_str::<Value>(user_input.trim()) {
                return Ok(json!({
                    "id": pending.id,
                    "result": { "answers": Value::Object(map) },
                })
                .to_string());
            }
            if pending.question_ids.len() == 1 {
                let mut answers = Map::new();
                answers.insert(
                    pending.question_ids[0].clone(),
                    json!({ "answers": [user_input] }),
                );
                return Ok(json!({
                    "id": pending.id,
                    "result": { "answers": Value::Object(answers) },
                })
                .to_string());
            }
            bail!(
                "pending Codex user input ({}) expects a JSON object mapping question IDs to {{\"answers\": [...]}}",
                pending.method
            );
        }
        other => {
            if matches!(
                parse_approval_choice(user_input),
                Some(ApprovalChoice::Decline | ApprovalChoice::Cancel)
            ) {
                return Ok(build_server_request_cancel_response(pending));
            }
            bail!(
                "unsupported pending Codex server request ({other}); send 'decline' or 'cancel' to reject it"
            );
        }
    }
}

pub(crate) fn build_server_request_cancel_response(pending: &PendingServerRequest) -> String {
    match pending.method.as_str() {
        "item/commandExecution/requestApproval" | "item/fileChange/requestApproval" => json!({
            "id": pending.id,
            "result": { "decision": "cancel" },
        })
        .to_string(),
        "execCommandApproval" | "applyPatchApproval" => json!({
            "id": pending.id,
            "result": { "decision": "abort" },
        })
        .to_string(),
        _ => json!({
            "id": pending.id,
            "error": {
                "code": -32000,
                "message": "declined by user",
            },
        })
        .to_string(),
    }
}

pub(crate) fn parse_incoming_line(line: &str) -> Result<IncomingMessage> {
    let value: Value = serde_json::from_str(line)?;
    let Some(obj) = value.as_object() else {
        bail!("Codex app-server emitted non-object JSON line");
    };
    let method = obj.get("method").and_then(Value::as_str).map(str::to_owned);
    let id = obj.get("id").cloned().filter(|v| !v.is_null());
    match (method, id) {
        (Some(method), Some(id)) => Ok(IncomingMessage::ServerRequest {
            id,
            method,
            params: obj.get("params").cloned().unwrap_or(Value::Null),
        }),
        (Some(method), None) => Ok(IncomingMessage::Notification {
            method,
            params: obj.get("params").cloned().unwrap_or(Value::Null),
        }),
        (None, Some(id)) => {
            if let Some(error) = obj.get("error") {
                let code = error.get("code").and_then(Value::as_i64).unwrap_or(-1);
                let message = error
                    .get("message")
                    .and_then(Value::as_str)
                    .unwrap_or("app-server returned an error")
                    .to_owned();
                Ok(IncomingMessage::ErrorResponse { id, code, message })
            } else {
                Ok(IncomingMessage::Response {
                    id,
                    result: obj.get("result").cloned().unwrap_or(Value::Null),
                })
            }
        }
        (None, None) => bail!("Codex app-server JSON message lacks both method and id"),
    }
}

pub(crate) fn request_id_matches(value: &Value, expected: u64) -> bool {
    value.as_u64() == Some(expected)
}

pub(crate) fn extract_thread_start(result: &Value) -> Result<ThreadStartInfo> {
    let thread_id = result
        .get("thread")
        .and_then(|t| t.get("id"))
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|id| !id.is_empty())
        .map(str::to_owned)
        .ok_or_else(|| anyhow::anyhow!("thread/start response missing thread.id"))?;
    let effective_model = result
        .get("model")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|v| !v.is_empty())
        .map(str::to_owned);
    let effective_effort = result
        .get("reasoningEffort")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|v| !v.is_empty())
        .map(str::to_owned);
    Ok(ThreadStartInfo {
        thread_id,
        effective_model,
        effective_effort,
    })
}

pub(crate) fn extract_turn_id(value: &Value) -> Option<String> {
    value
        .get("turn")
        .and_then(|turn| turn.get("id"))
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|id| !id.is_empty())
        .map(str::to_owned)
}

pub(crate) fn extract_turn_status_and_error(params: &Value) -> (Option<String>, Option<String>) {
    let turn = params.get("turn");
    let status = turn
        .and_then(|t| t.get("status"))
        .and_then(Value::as_str)
        .map(str::to_owned);
    let error = turn
        .and_then(|t| t.get("error"))
        .and_then(|err| err.get("message"))
        .and_then(Value::as_str)
        .map(str::to_owned);
    (status, error)
}

pub(crate) fn extract_last_agent_message_from_turn(params: &Value) -> Option<String> {
    let items = params
        .get("turn")
        .and_then(|t| t.get("items"))
        .and_then(Value::as_array)?;
    items.iter().rev().find_map(|item| {
        if item.get("type").and_then(Value::as_str) == Some("agentMessage") {
            item.get("text")
                .and_then(Value::as_str)
                .filter(|t| !t.trim().is_empty())
                .map(str::to_owned)
        } else {
            None
        }
    })
}

pub(crate) fn extract_item_info(item: &Value) -> Option<ItemInfo> {
    let kind = item.get("type").and_then(Value::as_str)?;
    let item_id = item
        .get("id")
        .and_then(Value::as_str)
        .filter(|s| !s.is_empty())
        .map(str::to_owned);
    match kind {
        "commandExecution" => {
            let cmd = item
                .get("command")
                .and_then(Value::as_str)
                .map(|c| truncate_preview(c, 96));
            let label = match cmd {
                Some(c) if !c.is_empty() => format!("command: {c}"),
                _ => "command".to_owned(),
            };
            Some(ItemInfo::Tool { item_id, label })
        }
        "fileChange" => Some(ItemInfo::Tool {
            item_id,
            label: "fileChange".to_owned(),
        }),
        "mcpToolCall" => {
            let tool = item
                .get("tool")
                .and_then(Value::as_str)
                .unwrap_or("mcpToolCall");
            let server = item.get("server").and_then(Value::as_str);
            let label = match server {
                Some(srv) if !srv.is_empty() => format!("{srv}/{tool}"),
                _ => tool.to_owned(),
            };
            Some(ItemInfo::Tool { item_id, label })
        }
        "agentMessage" => Some(ItemInfo::AgentMessage {
            text: item.get("text").and_then(Value::as_str).map(str::to_owned),
        }),
        "reasoning" => Some(ItemInfo::Reasoning),
        _ => Some(ItemInfo::Other),
    }
}

pub(crate) fn normalize_terminal_newlines(text: &str) -> String {
    let mut out = String::with_capacity(text.len() + 16);
    let mut prev_cr = false;
    for ch in text.chars() {
        if ch == '\n' && !prev_cr {
            out.push('\r');
        }
        out.push(ch);
        prev_cr = ch == '\r';
    }
    out
}

pub(crate) fn format_user_prompt(prompt: &str) -> String {
    let first_line = prompt.lines().next().unwrap_or(prompt);
    let preview = truncate_preview(first_line, PREVIEW_MAX_CHARS);
    let suffix = if prompt.chars().count() > preview.chars().count() {
        "..."
    } else {
        ""
    };
    format!("\x1b[1;36m› {preview}{suffix}\x1b[0m\r\n")
}

pub(crate) fn format_tool_started(label: &str) -> String {
    format!("\x1b[2m▸ {label}\x1b[0m\r\n")
}

pub(crate) fn format_approval_prompt(method: &str, params: &Value) -> String {
    let detail = params
        .get("command")
        .and_then(Value::as_str)
        .or_else(|| params.get("reason").and_then(Value::as_str))
        .or_else(|| {
            params
                .get("questions")
                .and_then(Value::as_array)
                .and_then(|arr| arr.first())
                .and_then(|q| q.get("question"))
                .and_then(Value::as_str)
        })
        .unwrap_or(method);
    let preview = truncate_preview(detail, PREVIEW_MAX_CHARS);
    format!("\x1b[33m[waiting: {method}] {preview}\x1b[0m\r\n")
}

fn truncate_preview(text: &str, max_chars: usize) -> String {
    let mut iter = text.chars();
    let preview: String = iter.by_ref().take(max_chars).collect();
    if iter.next().is_some() {
        format!("{preview}…")
    } else {
        preview
    }
}
