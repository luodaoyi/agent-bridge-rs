use std::sync::{Arc, Condvar, Mutex, atomic::AtomicBool, atomic::AtomicUsize, mpsc::sync_channel};

use serde_json::{Value, json};

use super::protocol::*;
use crate::{
    protocol::{HookActivity, SessionPhase, WorkerKind},
    session::{
        HookState, HostRevision, INITIAL_COLS, INITIAL_ROWS, OrphanPolicy, SCROLLBACK_ROWS,
        Session, SessionInner, TitleCallbacks, canonical_directory,
    },
};

#[test]
fn builds_handshake_thread_and_large_turn_requests() {
    let init: Value = serde_json::from_str(&build_initialize_request(1, "0.15.0")).unwrap();
    assert_eq!(init["id"], 1);
    assert_eq!(init["method"], "initialize");
    assert_eq!(init["params"]["clientInfo"]["name"], "agent-bridge");
    assert_eq!(init["params"]["clientInfo"]["version"], "0.15.0");

    let initialized: Value = serde_json::from_str(&build_initialized_notification()).unwrap();
    assert_eq!(initialized["method"], "initialized");
    assert!(initialized.get("id").is_none());

    let thread: Value = serde_json::from_str(&build_thread_start_request(
        2,
        r"D:\repo\worktree",
        Some("gpt-6.1-sol"),
        Some("never"),
        Some("workspace-write"),
    ))
    .unwrap();
    assert_eq!(thread["method"], "thread/start");
    assert_eq!(thread["params"]["cwd"], r"D:\repo\worktree");
    assert_eq!(thread["params"]["model"], "gpt-6.1-sol");
    assert_eq!(thread["params"]["approvalPolicy"], "never");
    assert_eq!(thread["params"]["sandbox"], "workspace-write");

    let long_prompt = format!(
        "单行长文本测试：{} \"quotes\" & 中文\n第二行内容",
        "啊".repeat(2_200)
    );
    assert!(long_prompt.chars().count() > 2_200);
    assert!(long_prompt.len() > 6_000);
    let turn: Value = serde_json::from_str(&build_turn_start_request(
        3,
        "thr-1",
        &long_prompt,
        Some("medium"),
    ))
    .unwrap();
    assert_eq!(turn["id"], 3);
    assert_eq!(turn["method"], "turn/start");
    assert_eq!(turn["params"]["threadId"], "thr-1");
    assert_eq!(turn["params"]["effort"], "medium");
    assert_eq!(turn["params"]["input"][0]["type"], "text");
    assert_eq!(turn["params"]["input"][0]["text"], long_prompt);

    let interrupt: Value =
        serde_json::from_str(&build_turn_interrupt_request(4, "thr-1", "turn-9")).unwrap();
    assert_eq!(interrupt["method"], "turn/interrupt");
    assert_eq!(interrupt["params"]["threadId"], "thr-1");
    assert_eq!(interrupt["params"]["turnId"], "turn-9");
}

#[test]
fn parses_incoming_jsonrpc_variants_and_thread_start_effective_receipt() {
    assert_eq!(
        parse_incoming_line(
            r#"{"id":2,"result":{"thread":{"id":"t-1"},"model":"m-eff","reasoningEffort":"high"}}"#
        )
        .unwrap(),
        IncomingMessage::Response {
            id: json!(2),
            result: json!({"thread":{"id":"t-1"},"model":"m-eff","reasoningEffort":"high"}),
        }
    );
    let info = extract_thread_start(
        &json!({"thread":{"id":"t-1"},"model":"m-eff","reasoningEffort":"high"}),
    )
    .unwrap();
    assert_eq!(info.thread_id, "t-1");
    assert_eq!(info.effective_model.as_deref(), Some("m-eff"));
    assert_eq!(info.effective_effort.as_deref(), Some("high"));

    assert_eq!(
        parse_incoming_line(r#"{"id":3,"error":{"code":-32600,"message":"bad request"}}"#).unwrap(),
        IncomingMessage::ErrorResponse {
            id: json!(3),
            code: -32600,
            message: "bad request".to_owned(),
        }
    );
    assert_eq!(
        parse_incoming_line(
            r#"{"id":9,"method":"item/commandExecution/requestApproval","params":{"command":"ls"}}"#
        )
        .unwrap(),
        IncomingMessage::ServerRequest {
            id: json!(9),
            method: "item/commandExecution/requestApproval".to_owned(),
            params: json!({"command":"ls"}),
        }
    );
    assert_eq!(
        parse_incoming_line(
            r#"{"method":"turn/completed","params":{"turn":{"id":"u1","status":"completed"}}}"#
        )
        .unwrap(),
        IncomingMessage::Notification {
            method: "turn/completed".to_owned(),
            params: json!({"turn":{"id":"u1","status":"completed"}}),
        }
    );
    assert!(parse_incoming_line("{}").is_err());
    assert!(parse_incoming_line("[]").is_err());
}

#[test]
fn builds_approval_and_user_input_responses() {
    let (cmd_req, reason, is_perm) = parse_server_request(
        json!(10),
        "item/commandExecution/requestApproval".to_owned(),
        &json!({"command": "echo hi"}),
    );
    assert_eq!(reason, "codex-approval-command");
    assert!(is_perm);
    assert_eq!(
        serde_json::from_str::<Value>(&build_server_request_response(&cmd_req, "approve").unwrap())
            .unwrap(),
        json!({"id": 10, "result": {"decision": "accept"}})
    );
    assert_eq!(
        serde_json::from_str::<Value>(&build_server_request_response(&cmd_req, "session").unwrap())
            .unwrap(),
        json!({"id": 10, "result": {"decision": "acceptForSession"}})
    );
    assert_eq!(
        serde_json::from_str::<Value>(&build_server_request_response(&cmd_req, "no").unwrap())
            .unwrap(),
        json!({"id": 10, "result": {"decision": "decline"}})
    );
    assert!(build_server_request_response(&cmd_req, "maybe").is_err());

    let (v1_req, _, _) =
        parse_server_request(json!(11), "execCommandApproval".to_owned(), &json!({}));
    assert_eq!(
        serde_json::from_str::<Value>(&build_server_request_response(&v1_req, "yes").unwrap())
            .unwrap(),
        json!({"id": 11, "result": {"decision": "approved"}})
    );
    assert_eq!(
        serde_json::from_str::<Value>(&build_server_request_response(&v1_req, "deny").unwrap())
            .unwrap(),
        json!({"id": 11, "result": {"decision": "denied"}})
    );

    let (q_req, q_reason, q_perm) = parse_server_request(
        json!(12),
        "item/tool/requestUserInput".to_owned(),
        &json!({"questions": [{"id": "q1", "question": "Proceed?"}]}),
    );
    assert_eq!(q_reason, "codex-user-input");
    assert!(!q_perm);
    assert_eq!(
        serde_json::from_str::<Value>(&build_server_request_response(&q_req, "ok").unwrap())
            .unwrap(),
        json!({"id": 12, "result": {"answers": {"q1": {"answers": ["ok"]}}}})
    );
}

#[test]
fn extracts_item_summaries_and_normalizes_newlines() {
    assert_eq!(
        normalize_terminal_newlines("a\nb\r\nc\n"),
        "a\r\nb\r\nc\r\n"
    );
    assert_eq!(
        extract_item_info(
            &json!({"type": "commandExecution", "id": "i1", "command": "cargo test"})
        ),
        Some(ItemInfo::Tool {
            item_id: Some("i1".to_owned()),
            label: "command: cargo test".to_owned(),
        })
    );
    assert_eq!(
        extract_item_info(&json!({"type": "agentMessage", "id": "m1", "text": "OK"})),
        Some(ItemInfo::AgentMessage {
            text: Some("OK".to_owned())
        })
    );
    assert_eq!(
        extract_last_agent_message_from_turn(&json!({
            "turn": {
                "items": [
                    {"type": "agentMessage", "id": "1", "text": "draft"},
                    {"type": "commandExecution", "id": "2", "command": "ls"},
                    {"type": "agentMessage", "id": "3", "text": "final answer"},
                ]
            }
        })),
        Some("final answer".to_owned())
    );
}

#[test]
fn app_server_session_resizes_rejects_raw_write_and_isolates_external_hooks() {
    let cwd = canonical_directory(std::path::Path::new(env!("CARGO_MANIFEST_DIR"))).unwrap();
    let (cmd_tx, _cmd_rx) = sync_channel(4);
    let control = Arc::new(super::driver::CodexAppServerControl::new(None, cmd_tx));
    let session = Session {
        inner: Mutex::new(SessionInner {
            session: "gbt-app-server-test".to_owned(),
            worker: WorkerKind::Codex,
            client_kind: None,
            owner: Some("owner".to_owned()),
            client_session_id: None,
            client_lease: None,
            orphan_policy: OrphanPolicy {
                lease_ms: 120_000,
                grace_ms: 600_000,
            },
            phase: SessionPhase::Idle,
            phase_changed_at_ms: 1,
            cwd: cwd.to_string_lossy().into_owned(),
            model: None,
            launch: None,
            always_approve: true,
            sandbox: None,
            dangerously_bypass: false,
            process_id: Some(99),
            created_at_ms: 1,
            updated_at_ms: 1,
            exit_code: None,
            error: None,
            title: None,
            parser: vt100::Parser::new_with_callbacks(
                INITIAL_ROWS,
                INITIAL_COLS,
                SCROLLBACK_ROWS,
                TitleCallbacks::default(),
            ),
            chunks: std::collections::VecDeque::new(),
            transcript_bytes: 0,
            next_cursor: 0,
            progress_revision: 0,
            last_progress_kind: None,
            last_progress_at_ms: None,
            structured_progress_seen: true,
            last_normalized_screen: String::new(),
            last_output_at_ms: None,
            process_done: false,
            reader_done: false,
            hook: HookState {
                activity: HookActivity::Done,
                ..HookState::default()
            },
        }),
        changed: Condvar::new(),
        host_revision: Arc::new(HostRevision::new()),
        writer_tx: Mutex::new(None),
        pending_writer_bytes: AtomicUsize::new(0),
        master: Mutex::new(None),
        scope_id: 0,
        #[cfg(unix)]
        termination: Mutex::new(crate::session::process::TerminationLevel::default()),
        close_lock: Mutex::new(()),
        #[cfg(windows)]
        scope_job: None,
        shutdown: AtomicBool::new(false),
        cleanup_claimed: AtomicBool::new(false),
        cleanup_committed: AtomicBool::new(false),
        pi_policy: None,
        turns_dir: None,
        codex_app_server: Some(control),
    };

    session.resize(100, 40).unwrap();
    let state = session.state().unwrap();
    assert_eq!((state.cols, state.rows), (100, 40));
    assert!(session.write_raw(b"raw".to_vec()).is_err());
    assert!(!session.is_active_codex_matching_cwd(&cwd));
}
