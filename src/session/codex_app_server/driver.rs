use std::{
    sync::{
        Arc, Condvar, Mutex,
        atomic::{AtomicBool, AtomicU64, AtomicUsize, Ordering},
        mpsc::{SyncSender, TrySendError, sync_channel},
    },
    time::{Duration, Instant},
};

use anyhow::{Context, Result, bail};

#[cfg(unix)]
use super::process::spawn_unix_app_server;
#[cfg(windows)]
use super::process::spawn_windows_app_server;
use super::{
    process::{
        spawn_child_waiter, spawn_stderr_reader, spawn_stdin_writer, spawn_stdout_reader,
        take_stderr_snippet,
    },
    protocol::{
        MAX_APP_SERVER_PROMPT_BYTES, PendingServerRequest, ThreadStartInfo,
        build_initialize_request, build_initialized_notification,
        build_server_request_cancel_response, build_server_request_response,
        build_thread_start_request, build_turn_interrupt_request, build_turn_start_request,
        format_user_prompt,
    },
};
use crate::{
    protocol::{HookActivity, ProgressKind, SessionPhase, WorkerKind, validate_owner},
    session::{
        HostRevision, INITIAL_COLS, INITIAL_ROWS, LaunchConfig, SCROLLBACK_ROWS, Session,
        SessionInner, TitleCallbacks, WRITER_QUEUE_CAPACITY, now_millis, phase_is_terminal,
        record_progress, set_phase,
    },
    worker::codex_app_server::{approval_policy_for, build_app_server_argv, sandbox_mode_for},
};

pub(super) const INIT_REQUEST_ID: u64 = 1;
pub(super) const THREAD_START_REQUEST_ID: u64 = 2;
const FIRST_DYNAMIC_REQUEST_ID: u64 = 3;
const HANDSHAKE_TIMEOUT: Duration = Duration::from_secs(15);

#[derive(Default)]
struct HandshakeState {
    init_result: Option<std::result::Result<(), String>>,
    thread_result: Option<std::result::Result<ThreadStartInfo, String>>,
    closed: bool,
}

pub(super) struct HandshakeChannel {
    state: Mutex<HandshakeState>,
    changed: Condvar,
}

impl HandshakeChannel {
    fn new() -> Self {
        Self {
            state: Mutex::new(HandshakeState::default()),
            changed: Condvar::new(),
        }
    }

    pub(super) fn complete_init(&self, result: std::result::Result<(), String>) {
        if let Ok(mut guard) = self.state.lock() {
            guard.init_result = Some(result);
            self.changed.notify_all();
        }
    }

    pub(super) fn complete_thread(&self, result: std::result::Result<ThreadStartInfo, String>) {
        if let Ok(mut guard) = self.state.lock() {
            guard.thread_result = Some(result);
            self.changed.notify_all();
        }
    }

    pub(super) fn mark_closed(&self) {
        if let Ok(mut guard) = self.state.lock() {
            guard.closed = true;
            self.changed.notify_all();
        }
    }

    fn wait_init(&self, deadline: Instant) -> Result<()> {
        let mut guard = self
            .state
            .lock()
            .map_err(|_| anyhow::anyhow!("app-server handshake lock was poisoned"))?;
        loop {
            if let Some(result) = guard.init_result.take() {
                return result.map_err(|msg| anyhow::anyhow!("Codex initialize failed: {msg}"));
            }
            if guard.closed {
                bail!("Codex app-server closed before responding to initialize");
            }
            let remaining = deadline.saturating_duration_since(Instant::now());
            if remaining.is_zero() {
                bail!("timed out waiting for Codex app-server initialize response");
            }
            let waited = self
                .changed
                .wait_timeout(guard, remaining)
                .map_err(|_| anyhow::anyhow!("app-server handshake wait failed"))?;
            guard = waited.0;
        }
    }

    fn wait_thread_start(&self, deadline: Instant) -> Result<ThreadStartInfo> {
        let mut guard = self
            .state
            .lock()
            .map_err(|_| anyhow::anyhow!("app-server handshake lock was poisoned"))?;
        loop {
            if let Some(result) = guard.thread_result.take() {
                return result.map_err(|msg| anyhow::anyhow!("Codex thread/start failed: {msg}"));
            }
            if guard.closed {
                bail!("Codex app-server closed before responding to thread/start");
            }
            let remaining = deadline.saturating_duration_since(Instant::now());
            if remaining.is_zero() {
                bail!("timed out waiting for Codex app-server thread/start response");
            }
            let waited = self
                .changed
                .wait_timeout(guard, remaining)
                .map_err(|_| anyhow::anyhow!("app-server handshake wait failed"))?;
            guard = waited.0;
        }
    }
}

#[derive(Default)]
pub(super) struct AppServerRuntimeState {
    pub(super) active_turn_id: Option<String>,
    pub(super) starting_turn_request_id: Option<u64>,
    pub(super) pending_request: Option<PendingServerRequest>,
    pub(super) next_turn_number: u32,
    pub(super) current_turn_final_message: Option<String>,
    pub(super) current_turn_delta_buf: String,
    pub(super) current_item_had_delta: bool,
}

impl AppServerRuntimeState {
    fn new() -> Self {
        Self {
            next_turn_number: 1,
            ..Self::default()
        }
    }

    pub(super) fn clear_turn_buffers(&mut self) {
        self.current_turn_final_message = None;
        self.current_turn_delta_buf.clear();
        self.current_item_had_delta = false;
    }
}

pub(in crate::session) struct CodexAppServerControl {
    cmd_tx: Mutex<Option<SyncSender<String>>>,
    next_request_id: AtomicU64,
    thread_id: Mutex<String>,
    effort: Option<String>,
    pub(super) runtime: Mutex<AppServerRuntimeState>,
    pub(super) handshake: Arc<HandshakeChannel>,
}

impl CodexAppServerControl {
    pub(super) fn new(effort: Option<String>, cmd_tx: SyncSender<String>) -> Self {
        Self {
            cmd_tx: Mutex::new(Some(cmd_tx)),
            next_request_id: AtomicU64::new(FIRST_DYNAMIC_REQUEST_ID),
            thread_id: Mutex::new(String::new()),
            effort,
            runtime: Mutex::new(AppServerRuntimeState::new()),
            handshake: Arc::new(HandshakeChannel::new()),
        }
    }

    fn send_frame(&self, frame: String) -> Result<()> {
        let guard = self
            .cmd_tx
            .lock()
            .map_err(|_| anyhow::anyhow!("Codex app-server input lock was poisoned"))?;
        let Some(tx) = guard.as_ref() else {
            bail!("Codex app-server input channel is closed");
        };
        match tx.try_send(frame) {
            Ok(()) => Ok(()),
            Err(TrySendError::Full(_)) => bail!("Codex app-server input queue is full"),
            Err(TrySendError::Disconnected(_)) => {
                bail!("Codex app-server input channel is closed")
            }
        }
    }

    fn next_id(&self) -> u64 {
        self.next_request_id.fetch_add(1, Ordering::Relaxed)
    }

    fn set_thread_id(&self, thread_id: String) {
        if let Ok(mut guard) = self.thread_id.lock() {
            *guard = thread_id;
        }
    }

    fn thread_id(&self) -> Result<String> {
        let guard = self
            .thread_id
            .lock()
            .map_err(|_| anyhow::anyhow!("Codex thread id lock was poisoned"))?;
        if guard.is_empty() {
            bail!("Codex app-server thread is not initialized");
        }
        Ok(guard.clone())
    }

    pub(in crate::session) fn shutdown(&self) {
        if let Ok(mut guard) = self.cmd_tx.lock() {
            guard.take();
        }
        self.handshake.mark_closed();
    }
}

pub(in crate::session) fn spawn_session(
    handle: String,
    config: LaunchConfig,
    host_revision: Arc<HostRevision>,
) -> Result<Arc<Session>> {
    if let Some(owner) = config.owner.as_deref() {
        validate_owner(owner)?;
    }
    let effort_native = config
        .launch
        .as_ref()
        .and_then(|launch| launch.applied_effort_native())
        .map(str::to_owned);
    let approval_policy = approval_policy_for(config.always_approve, config.dangerously_bypass);
    let sandbox_mode = sandbox_mode_for(
        config.always_approve,
        config.sandbox,
        config.dangerously_bypass,
    );
    let initial_prompt = config.prompt.clone();
    let cwd_str = config.cwd.to_string_lossy().into_owned();
    let model = config.model.clone();

    let (program, args) = build_app_server_argv(config.bin.as_os_str(), effort_native.as_deref());
    #[cfg(windows)]
    let (mut child, scope_id, worker_pid, scope_job) =
        spawn_windows_app_server(&program, &args, &config.cwd)?;
    #[cfg(unix)]
    let (mut child, scope_id, worker_pid) = spawn_unix_app_server(&program, &args, &config.cwd)?;

    let stdin = child
        .stdin
        .take()
        .context("Codex app-server stdin pipe is unavailable")?;
    let stdout = child
        .stdout
        .take()
        .context("Codex app-server stdout pipe is unavailable")?;
    let stderr = child
        .stderr
        .take()
        .context("Codex app-server stderr pipe is unavailable")?;

    let (cmd_tx, cmd_rx) = sync_channel::<String>(WRITER_QUEUE_CAPACITY);
    let control = Arc::new(CodexAppServerControl::new(effort_native, cmd_tx));
    let stderr_buf = Arc::new(Mutex::new(Vec::<u8>::new()));
    let now = now_millis();

    let session = Arc::new(Session {
        inner: Mutex::new(SessionInner {
            session: handle,
            worker: WorkerKind::Codex,
            client_kind: config.client_kind,
            owner: config.owner,
            client_session_id: config.client_session_id,
            client_lease: config.client_lease,
            orphan_policy: config.orphan_policy,
            phase: SessionPhase::Starting,
            phase_changed_at_ms: now,
            cwd: cwd_str.clone(),
            model: config.model,
            launch: config.launch.map(|launch| launch.receipt),
            always_approve: config.always_approve,
            sandbox: config.sandbox,
            dangerously_bypass: config.dangerously_bypass,
            process_id: Some(worker_pid),
            created_at_ms: now,
            updated_at_ms: now,
            exit_code: None,
            error: None,
            title: Some("Codex".to_owned()),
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
            hook: crate::session::HookState::default(),
        }),
        changed: Condvar::new(),
        host_revision,
        writer_tx: Mutex::new(None),
        pending_writer_bytes: AtomicUsize::new(0),
        master: Mutex::new(None),
        scope_id,
        #[cfg(unix)]
        termination: Mutex::new(crate::session::process::TerminationLevel::default()),
        close_lock: Mutex::new(()),
        #[cfg(windows)]
        scope_job: Some(scope_job),
        shutdown: AtomicBool::new(false),
        cleanup_claimed: AtomicBool::new(false),
        cleanup_committed: AtomicBool::new(false),
        pi_policy: None,
        turns_dir: config.pi_turns_dir,
        codex_app_server: Some(Arc::clone(&control)),
    });

    spawn_stderr_reader(stderr, Arc::clone(&stderr_buf));
    spawn_stdin_writer(Arc::clone(&session), stdin, cmd_rx);
    spawn_stdout_reader(Arc::clone(&session), Arc::clone(&control), stdout);
    spawn_child_waiter(Arc::clone(&session), Arc::clone(&control), child);

    let deadline = Instant::now() + HANDSHAKE_TIMEOUT;
    let init_result = (|| -> Result<ThreadStartInfo> {
        control.send_frame(build_initialize_request(
            INIT_REQUEST_ID,
            env!("CARGO_PKG_VERSION"),
        ))?;
        control.handshake.wait_init(deadline)?;
        control.send_frame(build_initialized_notification())?;
        control.send_frame(build_thread_start_request(
            THREAD_START_REQUEST_ID,
            &cwd_str,
            model.as_deref(),
            approval_policy,
            sandbox_mode,
        ))?;
        control.handshake.wait_thread_start(deadline)
    })();

    let thread_info = match init_result {
        Ok(info) => info,
        Err(error) => {
            let stderr_note = take_stderr_snippet(&stderr_buf);
            let _ = session.close_attempt(Instant::now() + Duration::from_secs(3));
            return Err(if stderr_note.is_empty() {
                error
            } else {
                error.context(format!("Codex app-server stderr: {stderr_note}"))
            });
        }
    };

    control.set_thread_id(thread_info.thread_id);
    {
        let mut inner = session
            .inner
            .lock()
            .map_err(|_| anyhow::anyhow!("session state lock was poisoned"))?;
        if let Some(launch) = inner.launch.as_mut() {
            launch.effective.model = thread_info.effective_model;
            launch.effective.effort = thread_info.effective_effort;
        }
        if initial_prompt.is_none() {
            set_phase(&mut inner, SessionPhase::Idle, now_millis());
            inner.hook.activity = HookActivity::Done;
            inner.title = Some("Ready | Codex".to_owned());
        }
    }
    session.signal_changed();

    if let Some(prompt) = initial_prompt
        && let Err(error) = start_turn(&session, &control, prompt)
    {
        let _ = session.close_attempt(Instant::now() + Duration::from_secs(3));
        return Err(error);
    }

    Ok(session)
}

pub(in crate::session) fn send_input(session: &Session, input: String) -> Result<()> {
    let Some(control) = session.codex_app_server.as_ref() else {
        bail!("session is not backed by Codex app-server");
    };
    if input.is_empty() {
        bail!("input must not be empty");
    }
    if input.len() > MAX_APP_SERVER_PROMPT_BYTES {
        bail!("input exceeds the 512 KiB Codex app-server limit");
    }
    if session.shutdown.load(Ordering::Acquire) {
        bail!("session has already stopped");
    }
    {
        let inner = session
            .inner
            .lock()
            .map_err(|_| anyhow::anyhow!("session state lock was poisoned"))?;
        if session.cleanup_claimed.load(Ordering::Acquire)
            || session.cleanup_committed.load(Ordering::Acquire)
        {
            bail!("session cleanup has started");
        }
        if inner.process_done || phase_is_terminal(inner.phase) || inner.error.is_some() {
            bail!("session is not writable");
        }
    }

    if input == "\u{3}" {
        return send_interrupt(session, control);
    }

    let pending = control
        .runtime
        .lock()
        .map_err(|_| anyhow::anyhow!("Codex runtime state lock was poisoned"))?
        .pending_request
        .clone();
    if let Some(pending) = pending {
        let frame = build_server_request_response(&pending, &input)?;
        control.send_frame(frame)?;
        if let Ok(mut rt) = control.runtime.lock() {
            rt.pending_request = None;
        }
        if let Ok(mut inner) = session.inner.lock() {
            let now = now_millis();
            inner.hook.activity = HookActivity::Working;
            inner.hook.permission_waiting = false;
            inner.hook.waiting_reason = None;
            set_phase(&mut inner, SessionPhase::Running, now);
            record_progress(&mut inner, ProgressKind::PhaseChanged, now);
            inner.updated_at_ms = now;
        }
        session.signal_changed();
        return Ok(());
    }

    start_turn(session, control, input)
}

fn send_interrupt(session: &Session, control: &CodexAppServerControl) -> Result<()> {
    let (pending, active_turn_id) = {
        let mut rt = control
            .runtime
            .lock()
            .map_err(|_| anyhow::anyhow!("Codex runtime state lock was poisoned"))?;
        (rt.pending_request.take(), rt.active_turn_id.clone())
    };
    if let Some(pending) = pending {
        let _ = control.send_frame(build_server_request_cancel_response(&pending));
        if let Ok(mut inner) = session.inner.lock() {
            inner.hook.permission_waiting = false;
            inner.hook.waiting_reason = None;
            inner.hook.activity = HookActivity::Working;
        }
    }
    if let Some(turn_id) = active_turn_id {
        let thread_id = control.thread_id()?;
        let id = control.next_id();
        control.send_frame(build_turn_interrupt_request(id, &thread_id, &turn_id))?;
    }
    session.signal_changed();
    Ok(())
}

fn start_turn(session: &Session, control: &CodexAppServerControl, prompt: String) -> Result<()> {
    let thread_id = control.thread_id()?;
    let request_id = control.next_id();
    {
        let mut rt = control
            .runtime
            .lock()
            .map_err(|_| anyhow::anyhow!("Codex runtime state lock was poisoned"))?;
        if rt.active_turn_id.is_some() || rt.starting_turn_request_id.is_some() {
            bail!(
                "a turn is already running in this Codex session; wait for tui-idle or send --interrupt first"
            );
        }
        rt.starting_turn_request_id = Some(request_id);
        rt.clear_turn_buffers();
    }
    let frame =
        build_turn_start_request(request_id, &thread_id, &prompt, control.effort.as_deref());
    if let Err(error) = control.send_frame(frame) {
        if let Ok(mut rt) = control.runtime.lock() {
            rt.starting_turn_request_id = None;
        }
        return Err(error);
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
    session.append_output(format_user_prompt(&prompt).into_bytes());
    Ok(())
}
