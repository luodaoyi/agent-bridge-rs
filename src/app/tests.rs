use super::*;
use crate::protocol::WaitCondition;

#[test]
fn dsh_create_and_doctor_parse_with_headless_constraints() {
    let args = |values: &[&str]| values.iter().map(|value| (*value).into()).collect();
    assert!(parse_args(args(&["create", "--worker", "dsh", "--prompt", "PONG"])).is_ok());
    assert!(matches!(
        parse_args(args(&["doctor", "--worker", "dsh"])),
        Ok(Action::Doctor(DoctorTarget::Dsh))
    ));
    let error = "invalid".parse::<DoctorTarget>().unwrap_err().to_string();
    assert_eq!(
        error,
        "unsupported doctor worker target: invalid; expected 'all', 'codex', 'pi', 'opencode', 'agy', or 'dsh'"
    );
    for values in [
        vec!["create", "--worker", "dsh"],
        vec!["create", "--worker", "dsh", "--prompt", "  "],
        vec![
            "create",
            "--worker",
            "dsh",
            "--prompt",
            "PONG",
            "--always-approve",
        ],
        vec!["create", "--worker", "dsh", "--pi-policy", "policy.json"],
        vec!["terminal", "--worker", "dsh"],
        vec!["__hook", "--worker", "dsh"],
    ] {
        assert!(parse_args(args(&values)).is_err(), "{values:?}");
    }
}

#[test]
fn pi_policy_requires_explicit_pi_worker_and_survives_cli_parsing() {
    let action = parse_args(vec![
        "create".into(),
        "--worker".into(),
        "pi".into(),
        "--pi-policy".into(),
        "policy.json".into(),
    ])
    .unwrap();
    assert!(
        matches!(action, Action::Rpc { request: Request::Create { pi_policy: Some(path), .. }, .. } if path == "policy.json")
    );
    for worker in ["grok", "codex"] {
        assert!(
            parse_args(vec![
                "create".into(),
                "--worker".into(),
                worker.into(),
                "--pi-policy".into(),
                "policy.json".into()
            ])
            .is_err()
        );
    }
}

#[test]
fn idle_upgrade_follows_server_upgrade_available_flag() -> Result<()> {
    let mut info: ServerInfo = serde_json::from_value(serde_json::json!({
        "version": "0.0.1",
        "process_id": 1,
        "started_at_ms": 0,
        "active_sessions": 0,
        "stopping": false,
        "future_field": true
    }))?;
    assert!(!should_upgrade_runtime(&info));
    info.installed_version = Some("99.0.0".to_owned());
    info.upgrade_available = true;
    assert!(should_upgrade_runtime(&info));
    info.upgrade_available = false;
    assert!(!should_upgrade_runtime(&info));
    Ok(())
}

#[test]
fn parses_wait_and_interrupt_commands() {
    assert!(matches!(
        parse_args(vec!["heartbeat".into()]).unwrap(),
        Action::Rpc {
            request: Request::Heartbeat,
            ..
        }
    ));
    assert!(matches!(
        parse_args(vec!["close-codex".into()]).unwrap(),
        Action::Rpc {
            request: Request::CloseClient,
            ..
        }
    ));
    assert!(matches!(
        parse_args(vec!["close-client".into()]).unwrap(),
        Action::Rpc {
            request: Request::CloseClient,
            ..
        }
    ));
    let action = parse_args(vec![
        "wait".into(),
        "--session".into(),
        "gbt-1".into(),
        "--for".into(),
        "tui-idle".into(),
    ])
    .unwrap();
    assert!(matches!(
        action,
        Action::Wait {
            session,
            condition: WaitCondition::TuiIdle,
            policy: WaitTimeoutPolicy::StallMs(wait::DEFAULT_STALL_TIMEOUT_MS),
        } if session == "gbt-1"
    ));

    let action = parse_args(vec![
        "send".into(),
        "--session".into(),
        "gbt-1".into(),
        "--interrupt".into(),
    ])
    .unwrap();
    assert!(matches!(
        action,
        Action::Rpc {
            request: Request::Send { input, .. },
            ..
        } if input == "\u{3}"
    ));
}

#[test]
fn create_and_terminal_create_require_explicit_worker_and_enforce_codex_only_flags() {
    assert!(parse_args(vec!["create".into(), "--cwd".into(), ".".into()]).is_err());
    assert!(parse_args(vec!["terminal".into(), "--prompt".into(), "hi".into()]).is_err());
    assert!(
        parse_args(vec![
            "create".into(),
            "--worker".into(),
            "grok".into(),
            "--sandbox".into(),
            "workspace-write".into(),
        ])
        .is_err()
    );
    assert!(
        parse_args(vec![
            "create".into(),
            "--worker".into(),
            "grok".into(),
            "--dangerously-bypass".into(),
        ])
        .is_err()
    );

    let codex_create = parse_args(vec![
        "create".into(),
        "--worker".into(),
        "codex".into(),
        "--cwd".into(),
        ".".into(),
        "--always-approve".into(),
        "--sandbox".into(),
        "read-only".into(),
    ])
    .unwrap();
    assert!(matches!(
        codex_create,
        Action::Rpc {
            request: Request::Create {
                pi_policy: None,
                worker: WorkerKind::Codex,
                always_approve: true,
                sandbox: Some(CodexSandboxMode::ReadOnly),
                dangerously_bypass: false,
                ..
            },
            ..
        }
    ));
}

#[test]
fn parses_hook_management_and_hidden_ingress_commands() {
    assert!(matches!(
        parse_args(vec!["hooks".into(), "install".into()]).unwrap(),
        Action::Hooks {
            action: HooksAction::Install,
            target: HooksTarget::Codex,
        }
    ));
    assert!(matches!(
        parse_args(vec![
            "hooks".into(),
            "status".into(),
            "--worker".into(),
            "codex".into(),
        ])
        .unwrap(),
        Action::Hooks {
            action: HooksAction::Status,
            target: HooksTarget::Codex,
        }
    ));
    assert!(matches!(
        parse_args(vec!["hooks".into(), "uninstall".into()]).unwrap(),
        Action::Hooks {
            action: HooksAction::Uninstall,
            target: HooksTarget::Codex,
        }
    ));
    assert!(matches!(
        parse_args(vec!["__hook".into()]).unwrap(),
        Action::InternalHook(WorkerKind::Codex)
    ));
    assert!(matches!(
        parse_args(vec![
            "__hook".into(),
            "--worker".into(),
            "codex".into(),
            "--protocol".into(),
            "5".into(),
        ])
        .unwrap(),
        Action::InternalHook(WorkerKind::Codex)
    ));
    assert!(parse_args(vec!["__hook".into(), "extra".into()]).is_err());
}

#[cfg(windows)]
#[test]
fn parses_internal_windows_job_child_without_shell_joining() {
    let action = parse_args(vec![
        "__windows-job-child".into(),
        "Local\\gate".into(),
        "Local\\pid".into(),
        "C:\\Program Files\\Grok\\grok.exe".into(),
        "--model".into(),
        "deepseek-v4-flash".into(),
    ])
    .unwrap();
    assert!(matches!(
        action,
        Action::InternalWindowsJobChild(arguments)
            if arguments == [
                OsString::from("Local\\gate"),
                OsString::from("Local\\pid"),
                OsString::from("C:\\Program Files\\Grok\\grok.exe"),
                OsString::from("--model"),
                OsString::from("deepseek-v4-flash"),
            ]
    ));
    assert!(parse_args(vec!["__windows-job-child".into()]).is_err());
}

#[test]
fn rejects_duplicate_and_conflicting_options() {
    assert!(
        parse_args(vec![
            "show".into(),
            "--session".into(),
            "one".into(),
            "--session".into(),
            "two".into(),
        ])
        .is_err()
    );
    assert!(
        parse_args(vec![
            "send".into(),
            "--session".into(),
            "one".into(),
            "--text".into(),
            "hello".into(),
            "--interrupt".into(),
        ])
        .is_err()
    );
    assert!(
        parse_args(vec![
            "terminal".into(),
            "--session".into(),
            "one".into(),
            "--prompt".into(),
            "new task".into(),
        ])
        .is_err()
    );
}

#[test]
fn parses_terminal_attach_and_create_modes() {
    let attach = parse_args(vec!["terminal".into(), "--session".into(), "gbt-1".into()]).unwrap();
    assert!(matches!(
        attach,
        Action::Terminal(TerminalOptions {
            session: Some(session),
            ..
        }) if session == "gbt-1"
    ));

    let create = parse_args(vec![
        "terminal".into(),
        "--worker".into(),
        "codex".into(),
        "--prompt".into(),
        "修复中文".into(),
        "--always-approve".into(),
    ])
    .unwrap();
    assert!(matches!(
        create,
        Action::Terminal(TerminalOptions {
            session: None,
            worker: Some(WorkerKind::Codex),
            prompt: Some(prompt),
            always_approve: true,
            ..
        }) if prompt == "修复中文"
    ));
}

#[test]
fn parses_server_run_foreground_command() {
    assert!(matches!(
        parse_args(vec!["server".into(), "restart".into()]),
        Ok(Action::Rpc {
            request: Request::ServerRestart { if_idle: false },
            auto_start: false,
        })
    ));
    assert!(matches!(
        parse_args(vec!["server".into(), "run".into()]).unwrap(),
        Action::InternalServer
    ));
    assert!(parse_args(vec!["server".into(), "run".into(), "--extra".into()]).is_err());
}

#[test]
fn parses_pi_worker_create_doctor_and_internal_hook() {
    let create = parse_args(vec![
        "create".into(),
        "--worker".into(),
        "pi".into(),
        "--model".into(),
        "anthropic/claude-sonnet:high".into(),
        "--always-approve".into(),
    ])
    .unwrap();
    assert!(matches!(
        create,
        Action::Rpc {
            request: Request::Create {
                pi_policy: None,
                worker: WorkerKind::Pi,
                model: Some(model),
                always_approve: true,
                ..
            },
            ..
        } if model == "anthropic/claude-sonnet:high"
    ));

    assert!(
        parse_args(vec![
            "create".into(),
            "--worker".into(),
            "pi".into(),
            "--sandbox".into(),
            "workspace-write".into(),
        ])
        .is_err()
    );

    assert!(matches!(
        parse_args(vec!["doctor".into(), "--worker".into(), "pi".into()]).unwrap(),
        Action::Doctor(DoctorTarget::Pi)
    ));

    assert!(matches!(
        parse_args(vec!["__hook".into(), "--worker".into(), "pi".into()]).unwrap(),
        Action::InternalHook(WorkerKind::Pi)
    ));
}

#[test]
fn parse_wait_supports_stall_wall_no_timeout_and_rejects_invalid_combinations() {
    assert!(matches!(
        parse_args(vec![
            "wait".into(),
            "--session".into(),
            "gbt-1".into(),
            "--for".into(),
            "exit".into(),
            "--stall-timeout-ms".into(),
            "45000".into(),
        ])
        .unwrap(),
        Action::Wait {
            condition: WaitCondition::Exit,
            policy: WaitTimeoutPolicy::StallMs(45_000),
            ..
        }
    ));

    assert!(matches!(
        parse_args(vec![
            "wait".into(),
            "--session".into(),
            "gbt-1".into(),
            "--for".into(),
            "tui-idle".into(),
            "--timeout-ms".into(),
            "15000".into(),
        ])
        .unwrap(),
        Action::Wait {
            condition: WaitCondition::TuiIdle,
            policy: WaitTimeoutPolicy::WallMs(15_000),
            ..
        }
    ));

    assert!(matches!(
        parse_args(vec![
            "wait".into(),
            "--session".into(),
            "gbt-1".into(),
            "--for".into(),
            "tui-idle".into(),
            "--no-timeout".into(),
        ])
        .unwrap(),
        Action::Wait {
            condition: WaitCondition::TuiIdle,
            policy: WaitTimeoutPolicy::NoTimeout,
            ..
        }
    ));

    assert!(
        parse_args(vec![
            "wait".into(),
            "--session".into(),
            "gbt-1".into(),
            "--for".into(),
            "tui-idle".into(),
            "--stall-timeout-ms".into(),
            "0".into(),
        ])
        .is_err()
    );
    assert!(
        parse_args(vec![
            "wait".into(),
            "--session".into(),
            "gbt-1".into(),
            "--for".into(),
            "tui-idle".into(),
            "--timeout-ms".into(),
            "0".into(),
        ])
        .is_err()
    );
    assert!(
        parse_args(vec![
            "wait".into(),
            "--session".into(),
            "gbt-1".into(),
            "--for".into(),
            "tui-idle".into(),
            "--no-timeout".into(),
            "--stall-timeout-ms".into(),
            "1000".into(),
        ])
        .is_err()
    );
    assert!(
        parse_args(vec![
            "wait".into(),
            "--session".into(),
            "gbt-1".into(),
            "--for".into(),
            "tui-idle".into(),
            "--timeout-ms".into(),
            "1000".into(),
            "--stall-timeout-ms".into(),
            "1000".into(),
        ])
        .is_err()
    );
}

fn mock_server_info(instance_id: &str, process_id: u32, started_at_ms: u64) -> ServerInfo {
    ServerInfo {
        launch_effort: false,
        version: "0.10.0".to_owned(),
        instance_id: instance_id.to_owned(),
        executable_path: None,
        installed_version: None,
        upgrade_available: false,
        process_id,
        started_at_ms,
        active_sessions: 1,
        web_url: None,
        stopping: false,
        hook_diagnostics: None,
    }
}

fn mock_session_state(progress_revision: u64) -> crate::protocol::SessionState {
    crate::protocol::SessionState {
        session: "gbt-1".to_owned(),
        worker: WorkerKind::Codex,
        client_kind: None,
        owner: None,
        client_session_id: None,
        client_state: crate::protocol::ClientLeaseState::Connected,
        client_lease_ms: Some(600_000),
        orphan_grace_ms: Some(1_800_000),
        client_last_seen_at_ms: Some(1),
        orphaned_at_ms: None,
        auto_close_at_ms: None,
        phase: crate::protocol::SessionPhase::Running,
        title: None,
        cwd: "/tmp".to_owned(),
        model: None,
        launch: None,
        outcome: None,
        result_turn: None,
        always_approve: false,
        sandbox: None,
        dangerously_bypass: false,
        process_id: None,
        screen: None,
        rows: 36,
        cols: 120,
        screen_ansi_base64: String::new(),
        last_cursor: 0,
        progress_revision,
        last_progress_kind: None,
        last_progress_at_ms: None,
        last_output_at_ms: None,
        created_at_ms: 1,
        updated_at_ms: 1,
        exit_code: None,
        error: None,
        activity: crate::protocol::HookActivity::Working,
        hook_event: None,
        hook_at_ms: None,
        tool_name: None,
        waiting_reason: None,
    }
}

#[test]
fn execute_wait_fires_stall_timeout_when_progress_revision_does_not_advance() {
    use std::cell::Cell;
    use std::time::{Duration, Instant};

    let base = Instant::now();
    let clock = Cell::new(base);
    let slices = Cell::new(0_usize);

    let resp = wait::execute_wait_with(
        "gbt-1",
        WaitCondition::TuiIdle,
        WaitTimeoutPolicy::StallMs(60_000),
        |req, _auto| match req {
            Request::ServerStatus => Ok(ResponseEnvelope::success(
                "s",
                ResponseResult::ServerInfo(mock_server_info("inst-1", 10, 100)),
            )),
            Request::Show { .. } => Ok(ResponseEnvelope::success(
                "sh",
                ResponseResult::Session(Box::new(mock_session_state(5))),
            )),
            Request::Wait { timeout_ms, .. } => {
                assert_eq!(timeout_ms, Some(30_000));
                slices.set(slices.get() + 1);
                clock.set(clock.get() + Duration::from_millis(30_000));
                Ok(ResponseEnvelope::success(
                    "w",
                    ResponseResult::Wait(crate::protocol::WaitResult {
                        session: "gbt-1".to_owned(),
                        condition: WaitCondition::TuiIdle,
                        satisfied: false,
                        timed_out: true,
                        stalled: false,
                        progress_revision: 5,
                        runtime_restarted: None,
                        phase: crate::protocol::SessionPhase::Running,
                        exit_code: None,
                        blocked_reason: None,
                        wait_reason: None,
                        outcome: None,
                        result_turn: None,
                        last_progress_kind: None,
                        since_last_progress_ms: None,
                        tool_name: None,
                        activity: None,
                    }),
                ))
            }
            other => panic!("unexpected request: {other:?}"),
        },
        || clock.get(),
    )
    .unwrap();

    assert_eq!(slices.get(), 2);
    assert!(matches!(
        resp.result,
        Some(ResponseResult::Wait(crate::protocol::WaitResult {
            satisfied: false,
            timed_out: true,
            stalled: true,
            progress_revision: 5,
            ..
        }))
    ));
}

#[test]
fn execute_wait_resets_stall_clock_when_progress_revision_advances() {
    use std::cell::Cell;
    use std::time::{Duration, Instant};

    let base = Instant::now();
    let clock = Cell::new(base);
    let slices = Cell::new(0_usize);

    let resp = wait::execute_wait_with(
        "gbt-1",
        WaitCondition::TuiIdle,
        WaitTimeoutPolicy::StallMs(50_000),
        |req, _auto| match req {
            Request::ServerStatus => Ok(ResponseEnvelope::success(
                "s",
                ResponseResult::ServerInfo(mock_server_info("inst-1", 10, 100)),
            )),
            Request::Show { .. } => Ok(ResponseEnvelope::success(
                "sh",
                ResponseResult::Session(Box::new(mock_session_state(1))),
            )),
            Request::Wait { .. } => {
                let n = slices.get() + 1;
                slices.set(n);
                clock.set(clock.get() + Duration::from_millis(30_000));
                if n <= 2 {
                    Ok(ResponseEnvelope::success(
                        "w",
                        ResponseResult::Wait(crate::protocol::WaitResult {
                            session: "gbt-1".to_owned(),
                            condition: WaitCondition::TuiIdle,
                            satisfied: false,
                            timed_out: true,
                            stalled: false,
                            progress_revision: 1 + n as u64,
                            runtime_restarted: None,
                            phase: crate::protocol::SessionPhase::Running,
                            exit_code: None,
                            blocked_reason: None,
                            wait_reason: None,
                            outcome: None,
                            result_turn: None,
                            last_progress_kind: None,
                            since_last_progress_ms: None,
                            tool_name: None,
                            activity: None,
                        }),
                    ))
                } else {
                    Ok(ResponseEnvelope::success(
                        "w",
                        ResponseResult::Wait(crate::protocol::WaitResult {
                            session: "gbt-1".to_owned(),
                            condition: WaitCondition::TuiIdle,
                            satisfied: true,
                            timed_out: false,
                            stalled: false,
                            progress_revision: 4,
                            runtime_restarted: None,
                            phase: crate::protocol::SessionPhase::Idle,
                            exit_code: None,
                            blocked_reason: None,
                            wait_reason: Some(crate::protocol::WaitReason::Completed),
                            outcome: None,
                            result_turn: None,
                            last_progress_kind: Some(crate::protocol::ProgressKind::TurnCompleted),
                            since_last_progress_ms: Some(0),
                            tool_name: None,
                            activity: Some(crate::protocol::HookActivity::Done),
                        }),
                    ))
                }
            }
            other => panic!("unexpected request: {other:?}"),
        },
        || clock.get(),
    )
    .unwrap();

    assert_eq!(slices.get(), 3);
    assert!(matches!(
        resp.result,
        Some(ResponseResult::Wait(crate::protocol::WaitResult {
            satisfied: true,
            timed_out: false,
            stalled: false,
            progress_revision: 4,
            ..
        }))
    ));
}

#[test]
fn execute_wait_no_timeout_continues_beyond_default_stall_limit() {
    use std::cell::Cell;
    use std::time::{Duration, Instant};

    let base = Instant::now();
    let clock = Cell::new(base);
    let slices = Cell::new(0_usize);

    let resp = wait::execute_wait_with(
        "gbt-1",
        WaitCondition::Exit,
        WaitTimeoutPolicy::NoTimeout,
        |req, _auto| match req {
            Request::ServerStatus => Ok(ResponseEnvelope::success(
                "s",
                ResponseResult::ServerInfo(mock_server_info("inst-1", 10, 100)),
            )),
            Request::Show { .. } => Ok(ResponseEnvelope::success(
                "sh",
                ResponseResult::Session(Box::new(mock_session_state(1))),
            )),
            Request::Wait { timeout_ms, .. } => {
                assert_eq!(timeout_ms, Some(30_000));
                let n = slices.get() + 1;
                slices.set(n);
                clock.set(clock.get() + Duration::from_millis(30_000));
                let done = n == 12;
                Ok(ResponseEnvelope::success(
                    "w",
                    ResponseResult::Wait(crate::protocol::WaitResult {
                        session: "gbt-1".to_owned(),
                        condition: WaitCondition::Exit,
                        satisfied: done,
                        timed_out: !done,
                        stalled: false,
                        progress_revision: 1,
                        runtime_restarted: None,
                        phase: if done {
                            crate::protocol::SessionPhase::Exited
                        } else {
                            crate::protocol::SessionPhase::Running
                        },
                        exit_code: if done { Some(0) } else { None },
                        blocked_reason: None,
                        wait_reason: done.then_some(crate::protocol::WaitReason::ProcessExited),
                        outcome: None,
                        result_turn: None,
                        last_progress_kind: None,
                        since_last_progress_ms: None,
                        tool_name: None,
                        activity: None,
                    }),
                ))
            }
            other => panic!("unexpected request: {other:?}"),
        },
        || clock.get(),
    )
    .unwrap();

    assert_eq!(slices.get(), 12);
    assert!(matches!(
        resp.result,
        Some(ResponseResult::Wait(crate::protocol::WaitResult {
            satisfied: true,
            exit_code: Some(0),
            ..
        }))
    ));
}

#[test]
fn execute_wait_reports_runtime_restarted_when_runtime_changes_mid_wait() {
    use std::cell::Cell;
    use std::time::Instant;

    let status_calls = Cell::new(0_usize);
    let resp = wait::execute_wait_with(
        "gbt-1",
        WaitCondition::TuiIdle,
        WaitTimeoutPolicy::NoTimeout,
        |req, _auto| match req {
            Request::ServerStatus => {
                let n = status_calls.get() + 1;
                status_calls.set(n);
                let id = if n == 1 { "inst-old" } else { "inst-new" };
                Ok(ResponseEnvelope::success(
                    "s",
                    ResponseResult::ServerInfo(mock_server_info(id, 10 + n as u32, 100)),
                ))
            }
            Request::Show { .. } => Ok(ResponseEnvelope::success(
                "sh",
                ResponseResult::Session(Box::new(mock_session_state(9))),
            )),
            Request::Wait { .. } => bail!("broken pipe during runtime restart"),
            other => panic!("unexpected request: {other:?}"),
        },
        Instant::now,
    )
    .unwrap();

    assert!(matches!(
        resp.result,
        Some(ResponseResult::Wait(crate::protocol::WaitResult {
            satisfied: false,
            timed_out: false,
            stalled: false,
            progress_revision: 9,
            runtime_restarted: Some(true),
            ..
        }))
    ));
}

#[test]
fn execute_wait_reports_runtime_restarted_when_wait_fails_on_new_runtime_instance() {
    use std::cell::Cell;
    use std::time::Instant;

    let status_calls = Cell::new(0_usize);
    let resp = wait::execute_wait_with(
        "gbt-1",
        WaitCondition::TuiIdle,
        WaitTimeoutPolicy::NoTimeout,
        |req, _auto| match req {
            Request::ServerStatus => {
                let n = status_calls.get() + 1;
                status_calls.set(n);
                let id = if n == 1 { "inst-old" } else { "inst-new" };
                Ok(ResponseEnvelope::success(
                    "s",
                    ResponseResult::ServerInfo(mock_server_info(id, 10 + n as u32, 100)),
                ))
            }
            Request::Show { .. } => Ok(ResponseEnvelope::success(
                "sh",
                ResponseResult::Session(Box::new(mock_session_state(11))),
            )),
            Request::Wait { .. } => Ok(ResponseEnvelope::failure(
                "w",
                "request_failed",
                "session not found: gbt-1",
            )),
            other => panic!("unexpected request: {other:?}"),
        },
        Instant::now,
    )
    .unwrap();

    assert!(resp.ok);
    assert!(matches!(
        resp.result,
        Some(ResponseResult::Wait(crate::protocol::WaitResult {
            satisfied: false,
            timed_out: false,
            stalled: false,
            progress_revision: 11,
            runtime_restarted: Some(true),
            ..
        }))
    ));
}

#[test]
fn execute_wait_fires_wall_timeout_even_when_progress_revision_advances() {
    use std::cell::Cell;
    use std::time::{Duration, Instant};

    let base = Instant::now();
    let clock = Cell::new(base);
    let slices = Cell::new(0_usize);

    let resp = wait::execute_wait_with(
        "gbt-1",
        WaitCondition::TuiIdle,
        WaitTimeoutPolicy::WallMs(50_000),
        |req, _auto| match req {
            Request::ServerStatus => Ok(ResponseEnvelope::success(
                "s",
                ResponseResult::ServerInfo(mock_server_info("inst-1", 10, 100)),
            )),
            Request::Show { .. } => Ok(ResponseEnvelope::success(
                "sh",
                ResponseResult::Session(Box::new(mock_session_state(1))),
            )),
            Request::Wait { .. } => {
                let n = slices.get() + 1;
                slices.set(n);
                clock.set(clock.get() + Duration::from_millis(30_000));
                Ok(ResponseEnvelope::success(
                    "w",
                    ResponseResult::Wait(crate::protocol::WaitResult {
                        session: "gbt-1".to_owned(),
                        condition: WaitCondition::TuiIdle,
                        satisfied: false,
                        timed_out: true,
                        stalled: false,
                        progress_revision: 1 + n as u64,
                        runtime_restarted: None,
                        phase: crate::protocol::SessionPhase::Running,
                        exit_code: None,
                        blocked_reason: None,
                        wait_reason: None,
                        outcome: None,
                        result_turn: None,
                        last_progress_kind: None,
                        since_last_progress_ms: None,
                        tool_name: None,
                        activity: None,
                    }),
                ))
            }
            other => panic!("unexpected request: {other:?}"),
        },
        || clock.get(),
    )
    .unwrap();

    assert_eq!(slices.get(), 2);
    assert!(matches!(
        resp.result,
        Some(ResponseResult::Wait(crate::protocol::WaitResult {
            satisfied: false,
            timed_out: true,
            stalled: false,
            progress_revision: 3,
            runtime_restarted: None,
            ..
        }))
    ));
}

#[test]
fn execute_wait_propagates_error_when_runtime_dies_without_restarting() {
    use std::time::Instant;

    let err = wait::execute_wait_with(
        "gbt-1",
        WaitCondition::TuiIdle,
        WaitTimeoutPolicy::NoTimeout,
        |req, _auto| match req {
            Request::ServerStatus if _auto => Ok(ResponseEnvelope::success(
                "s",
                ResponseResult::ServerInfo(mock_server_info("inst-1", 10, 100)),
            )),
            Request::ServerStatus => bail!("connection refused"),
            Request::Show { .. } => Ok(ResponseEnvelope::success(
                "sh",
                ResponseResult::Session(Box::new(mock_session_state(4))),
            )),
            Request::Wait { .. } => bail!("broken pipe"),
            other => panic!("unexpected request: {other:?}"),
        },
        Instant::now,
    )
    .unwrap_err();

    assert!(err.to_string().contains("broken pipe"));
}

#[test]
fn execute_wait_returns_immediately_on_non_timeout_early_server_result() {
    use std::cell::Cell;
    use std::time::Instant;

    let slices = Cell::new(0_usize);
    let resp = wait::execute_wait_with(
        "gbt-1",
        WaitCondition::TuiIdle,
        WaitTimeoutPolicy::NoTimeout,
        |req, _auto| match req {
            Request::ServerStatus => Ok(ResponseEnvelope::success(
                "s",
                ResponseResult::ServerInfo(mock_server_info("inst-1", 10, 100)),
            )),
            Request::Show { .. } => Ok(ResponseEnvelope::success(
                "sh",
                ResponseResult::Session(Box::new(mock_session_state(2))),
            )),
            Request::Wait { .. } => {
                slices.set(slices.get() + 1);
                Ok(ResponseEnvelope::success(
                    "w",
                    ResponseResult::Wait(crate::protocol::WaitResult {
                        session: "gbt-1".to_owned(),
                        condition: WaitCondition::TuiIdle,
                        satisfied: false,
                        timed_out: false,
                        stalled: false,
                        progress_revision: 2,
                        runtime_restarted: None,
                        phase: crate::protocol::SessionPhase::Stopped,
                        exit_code: None,
                        blocked_reason: None,
                        wait_reason: Some(crate::protocol::WaitReason::ProcessExited),
                        outcome: None,
                        result_turn: None,
                        last_progress_kind: None,
                        since_last_progress_ms: None,
                        tool_name: None,
                        activity: None,
                    }),
                ))
            }
            other => panic!("unexpected request: {other:?}"),
        },
        Instant::now,
    )
    .unwrap();

    assert_eq!(slices.get(), 1);
    assert!(matches!(
        resp.result,
        Some(ResponseResult::Wait(crate::protocol::WaitResult {
            satisfied: false,
            timed_out: false,
            phase: crate::protocol::SessionPhase::Stopped,
            ..
        }))
    ));
}

#[test]
fn read_validates_limit_bounds_and_supports_help() {
    for bad in ["0", "65537", "200000"] {
        let err = parse_args(vec![
            "read".into(),
            "--session".into(),
            "gbt-1".into(),
            "--cursor".into(),
            "0".into(),
            "--limit".into(),
            bad.into(),
        ])
        .err()
        .expect("out-of-range limit must fail");
        let msg = format!("{err:#}");
        assert!(msg.contains("1") && msg.contains("65536"), "{bad}: {msg}");
    }

    for ok in ["1", "65536"] {
        let action = parse_args(vec![
            "read".into(),
            "--session".into(),
            "gbt-1".into(),
            "--cursor".into(),
            "0".into(),
            "--limit".into(),
            ok.into(),
        ])
        .unwrap();
        assert!(matches!(
            action,
            Action::Rpc {
                request: Request::Read {
                    limit: Some(limit),
                    ..
                },
                ..
            } if limit.to_string() == ok
        ));
    }

    assert!(matches!(
        parse_args(vec!["read".into(), "--help".into()]).unwrap(),
        Action::CommandHelp(cmd) if cmd == "read"
    ));
    assert!(matches!(
        parse_args(vec!["output".into(), "--help".into()]).unwrap(),
        Action::CommandHelp(cmd) if cmd == "output"
    ));
}

#[test]
fn output_command_parses_turn_pagination_and_export_flags() {
    let latest = parse_args(vec![
        "output".into(),
        "--session".into(),
        "gbt-1".into(),
        "--turn".into(),
        "latest".into(),
        "--offset".into(),
        "128".into(),
        "--limit".into(),
        "65536".into(),
    ])
    .unwrap();
    assert!(matches!(
        latest,
        Action::Output(OutputCommandOptions {
            session,
            turn: None,
            offset: Some(128),
            limit: Some(65536),
            out_path: None,
        }) if session == "gbt-1"
    ));

    let export = parse_args(vec![
        "output".into(),
        "--session".into(),
        "gbt-1".into(),
        "--turn".into(),
        "2".into(),
        "--out".into(),
        "report.txt".into(),
    ])
    .unwrap();
    assert!(matches!(
        export,
        Action::Output(OutputCommandOptions {
            turn: Some(2),
            out_path: Some(path),
            ..
        }) if path == "report.txt"
    ));

    assert!(
        parse_args(vec![
            "output".into(),
            "--session".into(),
            "gbt-1".into(),
            "--out".into(),
            "report.txt".into(),
            "--limit".into(),
            "1024".into(),
        ])
        .is_err()
    );
    assert!(
        parse_args(vec![
            "output".into(),
            "--session".into(),
            "gbt-1".into(),
            "--turn".into(),
            "0".into(),
        ])
        .is_err()
    );
}

#[test]
fn output_export_assembles_multipage_utf8_report_with_compact_stdout_summary() {
    let temp = tempfile::TempDir::new().unwrap();
    let export_path = temp.path().join("pi-report.txt");
    let mut full_report = String::from("BEGIN-TURN-2\n");
    for i in 1..=700 {
        full_report.push_str(&format!(
            "[{i}] 第2轮审计条目：中文多字节文本与编号完整性回归验证，确保超过64KiB时导出不丢字不乱码。\n"
        ));
    }
    full_report.push_str("END-TURN-2\n");
    assert!(full_report.len() > 65_536);

    let result = output::execute_output_with(
        OutputCommandOptions {
            session: "gbt-pi-87".to_owned(),
            turn: None,
            offset: None,
            limit: None,
            out_path: Some(export_path.to_string_lossy().into_owned()),
        },
        |request| match request {
            Request::Output {
                session,
                turn,
                offset,
                limit,
            } => {
                assert_eq!(session, "gbt-pi-87");
                let start = offset.unwrap_or(0) as usize;
                let max_bytes = limit.unwrap_or(16_384) as usize;
                let mut end = (start + max_bytes).min(full_report.len());
                while end > start && !full_report.is_char_boundary(end) {
                    end -= 1;
                }
                if end == start && start < full_report.len() {
                    end = start + full_report[start..].chars().next().unwrap().len_utf8();
                }
                let eof = end == full_report.len();
                // Simulate concurrent turn=2 resolved on page 1 and locked on subsequent pages.
                let resolved = turn.unwrap_or(2);
                assert_eq!(resolved, 2);
                Ok(ResponseEnvelope::success(
                    "req-out",
                    ResponseResult::TurnOutput(crate::protocol::TurnOutputResult {
                        session,
                        turn: resolved,
                        available_turns: vec![1, 2],
                        source: crate::protocol::TURN_OUTPUT_SOURCE_PI.to_owned(),
                        offset: start as u64,
                        next_offset: end as u64,
                        total_bytes: full_report.len() as u64,
                        text: full_report[start..end].to_owned(),
                        eof,
                    }),
                ))
            }
            other => panic!("unexpected request: {other:?}"),
        },
    )
    .unwrap();

    assert!(result.is_ok());
    let summary_json = serde_json::to_string(&result).unwrap();
    assert!(
        summary_json.len() < 4096,
        "summary json should stay compact, got {} bytes",
        summary_json.len()
    );
    let written = std::fs::read_to_string(&export_path).unwrap();
    assert_eq!(written, full_report);
    assert!(written.starts_with("BEGIN-TURN-2\n"));
    assert!(written.ends_with("END-TURN-2\n"));
    for i in 1..=700 {
        assert!(written.contains(&format!("[{i}] ")), "missing item {i}");
    }
}

#[test]
fn output_export_rejects_unrelated_or_incomplete_pages_without_replacing_a_report() {
    use crate::protocol::{TURN_OUTPUT_SOURCE_PI, TurnOutputResult, decode_response, encode_frame};

    let temp = tempfile::tempdir().unwrap();
    let path = temp.path().join("report.txt");
    std::fs::write(&path, "keep the previous result").unwrap();
    let first = TurnOutputResult {
        session: "gbt-1".to_owned(),
        turn: 7,
        available_turns: vec![7],
        source: TURN_OUTPUT_SOURCE_PI.to_owned(),
        offset: 0,
        next_offset: 3,
        total_bytes: 6,
        text: "第".to_owned(),
        eof: false,
    };
    let last = TurnOutputResult {
        offset: 3,
        next_offset: 6,
        text: "一".to_owned(),
        eof: true,
        ..first.clone()
    };
    let bad_pages = [
        TurnOutputResult {
            session: "gbt-2".to_owned(),
            ..last.clone()
        },
        TurnOutputResult {
            turn: 8,
            ..last.clone()
        },
        first.clone(),
        TurnOutputResult {
            next_offset: 3,
            text: String::new(),
            ..last.clone()
        },
        TurnOutputResult {
            text: String::new(),
            ..last.clone()
        },
        TurnOutputResult {
            offset: 6,
            text: String::new(),
            ..last.clone()
        },
        TurnOutputResult {
            source: "another_source".to_owned(),
            ..last.clone()
        },
        TurnOutputResult {
            text: String::new(),
            next_offset: 3,
            total_bytes: 3,
            ..last
        },
    ];
    for bad_page in bad_pages {
        let mut pages = [first.clone(), bad_page].into_iter();
        let result = output::execute_output_with(
            OutputCommandOptions {
                session: "gbt-1".to_owned(),
                turn: None,
                offset: None,
                limit: None,
                out_path: Some(path.to_string_lossy().into_owned()),
            },
            |_| {
                let response = ResponseEnvelope::success(
                    "output-request",
                    ResponseResult::TurnOutput(pages.next().unwrap()),
                );
                decode_response(&encode_frame(&response)?)
            },
        );
        assert!(result.is_err());
        assert_eq!(
            std::fs::read_to_string(&path).unwrap(),
            "keep the previous result"
        );
    }
}

#[test]
fn execute_wait_reports_tool_silent_when_working_tool_stalls_and_keeps_lease_calls_flowing() {
    use std::cell::{Cell, RefCell};
    use std::time::{Duration, Instant};

    let base = Instant::now();
    let clock = Cell::new(base);
    let wait_calls = Cell::new(0_usize);
    let mut initial = mock_session_state(3);
    initial.worker = WorkerKind::Pi;
    initial.last_progress_kind = Some(crate::protocol::ProgressKind::ToolStarted);
    initial.tool_name = Some("bash".to_owned());
    initial.activity = crate::protocol::HookActivity::Working;
    let initial_cell = RefCell::new(Some(initial));

    let resp = wait::execute_wait_with(
        "gbt-1",
        WaitCondition::TuiIdle,
        WaitTimeoutPolicy::StallMs(5_000),
        |req, _auto| match req {
            Request::ServerStatus => Ok(ResponseEnvelope::success(
                "s",
                ResponseResult::ServerInfo(mock_server_info("inst-1", 10, 100)),
            )),
            Request::Show { .. } => Ok(ResponseEnvelope::success(
                "sh",
                ResponseResult::Session(Box::new(initial_cell.borrow_mut().take().unwrap())),
            )),
            Request::Wait { timeout_ms, .. } => {
                assert_eq!(timeout_ms, Some(5_000));
                wait_calls.set(wait_calls.get() + 1);
                clock.set(clock.get() + Duration::from_millis(5_000));
                Ok(ResponseEnvelope::success(
                    "w",
                    ResponseResult::Wait(crate::protocol::WaitResult {
                        session: "gbt-1".to_owned(),
                        condition: WaitCondition::TuiIdle,
                        satisfied: false,
                        timed_out: true,
                        stalled: false,
                        progress_revision: 3,
                        runtime_restarted: None,
                        phase: crate::protocol::SessionPhase::Running,
                        exit_code: None,
                        blocked_reason: None,
                        wait_reason: None,
                        outcome: None,
                        result_turn: None,
                        last_progress_kind: Some(crate::protocol::ProgressKind::ToolStarted),
                        since_last_progress_ms: Some(5_000),
                        tool_name: Some("bash".to_owned()),
                        activity: Some(crate::protocol::HookActivity::Working),
                    }),
                ))
            }
            other => panic!("unexpected request: {other:?}"),
        },
        || clock.get(),
    )
    .unwrap();

    assert_eq!(wait_calls.get(), 1);
    match resp.result {
        Some(ResponseResult::Wait(result)) => {
            assert!(!result.satisfied);
            assert!(result.timed_out);
            assert!(result.stalled);
            assert_eq!(
                result.wait_reason,
                Some(crate::protocol::WaitReason::ToolSilent)
            );
            assert_eq!(
                result.outcome,
                Some(crate::protocol::SessionOutcome::Stalled)
            );
            assert_eq!(
                result.last_progress_kind,
                Some(crate::protocol::ProgressKind::ToolStarted)
            );
            assert_eq!(result.tool_name.as_deref(), Some("bash"));
            assert_eq!(result.since_last_progress_ms, Some(5_000));
        }
        other => panic!("unexpected result: {other:?}"),
    }
}

#[test]
fn execute_wait_distinguishes_args_stall_from_tool_silent_and_valid_delta_resets_clock() {
    use std::cell::{Cell, RefCell};
    use std::time::{Duration, Instant};

    let base = Instant::now();
    let clock = Cell::new(base);
    let slices = Cell::new(0_usize);
    let mut initial = mock_session_state(2);
    initial.worker = WorkerKind::Pi;
    initial.last_progress_kind = Some(crate::protocol::ProgressKind::TurnStarted);
    initial.tool_name = None;
    initial.activity = crate::protocol::HookActivity::Working;
    let initial_cell = RefCell::new(Some(initial));

    let resp = wait::execute_wait_with(
        "gbt-1",
        WaitCondition::TuiIdle,
        WaitTimeoutPolicy::StallMs(5_000),
        |req, _auto| match req {
            Request::ServerStatus => Ok(ResponseEnvelope::success(
                "s",
                ResponseResult::ServerInfo(mock_server_info("inst-1", 10, 100)),
            )),
            Request::Show { .. } => Ok(ResponseEnvelope::success(
                "sh",
                ResponseResult::Session(Box::new(initial_cell.borrow_mut().take().unwrap())),
            )),
            Request::Wait { .. } => {
                let n = slices.get() + 1;
                slices.set(n);
                clock.set(clock.get() + Duration::from_millis(3_000));
                // Slice 1 advances via tool_args_delta (tool_name remains None); slices 2-3 stall.
                let rev = 3;
                Ok(ResponseEnvelope::success(
                    "w",
                    ResponseResult::Wait(crate::protocol::WaitResult {
                        session: "gbt-1".to_owned(),
                        condition: WaitCondition::TuiIdle,
                        satisfied: false,
                        timed_out: true,
                        stalled: false,
                        progress_revision: rev,
                        runtime_restarted: None,
                        phase: crate::protocol::SessionPhase::Running,
                        exit_code: None,
                        blocked_reason: None,
                        wait_reason: None,
                        outcome: None,
                        result_turn: None,
                        last_progress_kind: Some(crate::protocol::ProgressKind::ToolArgsDelta),
                        since_last_progress_ms: Some(0),
                        tool_name: None,
                        activity: Some(crate::protocol::HookActivity::Working),
                    }),
                ))
            }
            other => panic!("unexpected request: {other:?}"),
        },
        || clock.get(),
    )
    .unwrap();

    assert_eq!(slices.get(), 3);
    match resp.result {
        Some(ResponseResult::Wait(result)) => {
            assert!(result.timed_out);
            assert!(result.stalled);
            assert_eq!(
                result.wait_reason,
                Some(crate::protocol::WaitReason::Stalled)
            );
            assert_eq!(
                result.last_progress_kind,
                Some(crate::protocol::ProgressKind::ToolArgsDelta)
            );
            assert_eq!(result.tool_name, None);
            assert_eq!(result.since_last_progress_ms, Some(6_000));
        }
        other => panic!("unexpected result: {other:?}"),
    }
}

#[test]
fn parses_launch_effort_for_create_and_terminal_creation_only() {
    for cmd in ["create", "terminal"] {
        let args = |effort: &str| {
            [
                cmd,
                "--worker",
                "pi",
                "--model",
                "中文 model:low",
                "--effort",
                effort,
            ]
            .into_iter()
            .map(std::ffi::OsString::from)
            .collect()
        };
        let action = parse_args(args("low")).unwrap();
        let (effort, model) = match action {
            Action::Rpc {
                request: Request::Create { effort, model, .. },
                ..
            } => (effort, model),
            Action::Terminal(TerminalOptions { effort, model, .. }) => (effort, model),
            _ => panic!("expected a session creation action"),
        };
        assert_eq!(effort, Some(LaunchEffort::Low));
        assert_eq!(model.as_deref(), Some("中文 model:low"));
        assert!(parse_args(args("unrecognized")).is_err());
    }
    assert!(
        parse_args(
            ["terminal", "--session", "gbt-1", "--effort", "high"]
                .into_iter()
                .map(std::ffi::OsString::from)
                .collect()
        )
        .is_err()
    );
}

#[test]
fn only_explicit_effort_requires_positive_runtime_advertisement() {
    let legacy_info = serde_json::json!({
        "version": "0.0.1",
        "process_id": 1,
        "started_at_ms": 0,
        "active_sessions": 1,
        "stopping": false,
    });
    let legacy = ResponseResult::ServerInfo(serde_json::from_value(legacy_info.clone()).unwrap());
    let mut capable: ServerInfo = serde_json::from_value(legacy_info).unwrap();
    capable.launch_effort = true;
    let current = ResponseResult::ServerInfo(capable);
    let request = |effort| Request::Create {
        worker: WorkerKind::Pi,
        cwd: "/workspace".into(),
        pi_policy: None,
        prompt: None,
        model: None,
        effort,
        owner: None,
        always_approve: false,
        sandbox: None,
        dangerously_bypass: false,
        prefer_pty: false,
    };
    assert!(require_launch_effort(&request(None), Some(&legacy)).is_ok());
    let explicit = request(Some(LaunchEffort::High));
    let error = require_launch_effort(&explicit, Some(&legacy)).unwrap_err();
    assert!(error.to_string().contains("does not support --effort"));
    assert!(require_launch_effort(&explicit, Some(&current)).is_ok());
}

#[test]
fn retired_workers_are_rejected_while_agy_remains_enabled() {
    use std::ffi::OsString;

    let parse = |args: &[&str]| parse_args(args.iter().copied().map(OsString::from).collect());
    assert!(parse(&["create", "--worker", "gemini", "--prompt", "原样任务"]).is_err());
    assert!(parse(&["doctor", "--worker", "gemini"]).is_err());
    assert!(matches!(
        parse(&["create", "--worker", "agy", "--prompt", "原样任务", "--effort", "low"]),
        Ok(Action::Rpc {
            request: Request::Create { worker: WorkerKind::Agy, prompt: Some(prompt), effort: Some(crate::protocol::LaunchEffort::Low), .. },
            ..
        }) if prompt == "原样任务"
    ));
    assert!(matches!(
        parse(&["doctor", "--worker", "agy"]),
        Ok(Action::Doctor(DoctorTarget::Agy))
    ));
    for args in [
        &["create", "--worker", "agy"][..],
        &[
            "create",
            "--worker",
            "agy",
            "--prompt",
            "test",
            "--pi-policy",
            "role.json",
        ],
        &[
            "create",
            "--worker",
            "agy",
            "--prompt",
            "test",
            "--always-approve",
        ],
        &["terminal", "--worker", "agy", "--prompt", "test"],
        &["__hook", "--worker", "agy"],
        &["create", "--worker", "gemini"][..],
        &[
            "create",
            "--worker",
            "gemini",
            "--prompt",
            "test",
            "--pi-policy",
            "role.json",
        ],
        &[
            "create",
            "--worker",
            "gemini",
            "--prompt",
            "test",
            "--always-approve",
        ],
        &["terminal", "--worker", "gemini", "--prompt", "test"],
        &["__hook", "--worker", "gemini"],
    ] {
        assert!(parse(args).is_err(), "{args:?}");
    }
}
