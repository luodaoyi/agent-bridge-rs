use super::*;

pub(super) fn apply_hook_event_state(inner: &mut SessionInner, event: HookEvent, now: u64) {
    inner.structured_progress_seen = true;
    let is_pi = inner.worker == WorkerKind::Pi;
    let candidate_turn = if is_pi && event.kind == HookEventKind::Stop {
        event.result_turn
    } else {
        None
    };
    if let Some(turn) = candidate_turn {
        if inner.hook.last_result_turn.is_some_and(|seen| turn <= seen) {
            return;
        }
        // A report observed without a trusted binding must not be adopted on replay.
        inner.hook.last_result_turn = Some(turn);
    }
    if is_pi && event.kind == HookEventKind::UserPromptSubmit {
        inner.hook.pi_receipt_state = match inner.hook.pi_receipt_state {
            PiReceiptState::Running | PiReceiptState::Ambiguous => PiReceiptState::Ambiguous,
            _ => PiReceiptState::Running,
        };
    }
    // FIFO worker lifecycle records cannot complete a queued prompt before its start.
    if is_pi
        && inner.hook.pi_receipt_state == PiReceiptState::AwaitingStart
        && matches!(
            event.kind,
            HookEventKind::Stop | HookEventKind::StopFailure | HookEventKind::Interrupt
        )
    {
        return;
    }
    let effect = if inner.hook.turn_end.is_some()
        && !matches!(
            event.kind,
            HookEventKind::SessionStart
                | HookEventKind::UserPromptSubmit
                | HookEventKind::Stop
                | HookEventKind::StopFailure
                | HookEventKind::SessionEnd
        ) {
        HookEffect::RecordOnly
    } else {
        hook_effect(&event)
    };
    let mut progress_to_record: Option<ProgressKind> = None;
    match effect {
        HookEffect::Reset => {
            inner.hook.activity = HookActivity::Unknown;
            inner.hook.tool_name = None;
            inner.hook.active_tools.clear();
            inner.hook.waiting_reason = None;
            inner.hook.turn_end = None;
            inner.hook.result_turn = None;
        }
        HookEffect::Working { tool_name } => {
            let was_working = inner.hook.activity == HookActivity::Working;
            let same_event = inner.hook.last_event == Some(event.kind);
            let prev_tool_name = inner.hook.tool_name.clone();
            let mut active_tools_changed = false;

            match event.kind {
                HookEventKind::PreToolUse => {
                    if let Some(call_id) = event.tool_call_id.as_deref() {
                        if let Some(existing) = inner
                            .hook
                            .active_tools
                            .iter_mut()
                            .find(|(id, _)| id.as_deref() == Some(call_id))
                        {
                            if existing.1 != tool_name {
                                existing.1 = tool_name.clone();
                                active_tools_changed = true;
                            }
                        } else {
                            inner
                                .hook
                                .active_tools
                                .push((Some(call_id.to_owned()), tool_name.clone()));
                            active_tools_changed = true;
                        }
                    } else {
                        inner.hook.active_tools.push((None, tool_name.clone()));
                        active_tools_changed = true;
                    }
                    inner.hook.tool_name = inner
                        .hook
                        .active_tools
                        .last()
                        .and_then(|(_, name)| name.clone())
                        .or(tool_name.clone());
                }
                HookEventKind::PostToolUse
                | HookEventKind::PostToolUseFailure
                | HookEventKind::PermissionDenied => {
                    if let Some(call_id) = event.tool_call_id.as_deref() {
                        if let Some(pos) = inner
                            .hook
                            .active_tools
                            .iter()
                            .rposition(|(id, _)| id.as_deref() == Some(call_id))
                        {
                            inner.hook.active_tools.remove(pos);
                            active_tools_changed = true;
                        }
                    } else if let Some(name) = event.tool_name.as_deref() {
                        if let Some(pos) = inner
                            .hook
                            .active_tools
                            .iter()
                            .rposition(|(_, active_name)| active_name.as_deref() == Some(name))
                        {
                            inner.hook.active_tools.remove(pos);
                            active_tools_changed = true;
                        } else if inner.hook.active_tools.pop().is_some() {
                            active_tools_changed = true;
                        }
                    } else if inner.hook.active_tools.pop().is_some() {
                        active_tools_changed = true;
                    }
                    inner.hook.tool_name = inner
                        .hook
                        .active_tools
                        .last()
                        .and_then(|(_, name)| name.clone());
                }
                _ => {
                    if event.kind == HookEventKind::UserPromptSubmit {
                        inner.hook.active_tools.clear();
                        inner.hook.turn_end = None;
                        inner.hook.result_turn = None;
                    }
                    inner.hook.tool_name = tool_name;
                }
            }

            let is_duplicate = was_working
                && !active_tools_changed
                && prev_tool_name == inner.hook.tool_name
                && same_event
                && inner.hook.turn_end.is_none()
                && inner.phase == SessionPhase::Running;

            let permission_resolved = inner.hook.permission_waiting
                && event.tool_call_id.is_some()
                && event.tool_call_id == inner.hook.permission_call_id;
            let preserve_waiting = inner.hook.activity == HookActivity::Waiting
                && !permission_resolved
                && matches!(
                    event.kind,
                    HookEventKind::PostToolUse
                        | HookEventKind::PostToolUseFailure
                        | HookEventKind::PermissionDenied
                )
                && event.tool_call_id.as_deref() != Some("__ui_prompt__");

            if !preserve_waiting {
                inner.hook.activity = HookActivity::Working;
                inner.hook.waiting_reason = None;
            }
            let phase_changed = set_phase(inner, SessionPhase::Running, now);
            if !preserve_waiting && (!is_duplicate || phase_changed) {
                progress_to_record = Some(match event.kind {
                    HookEventKind::UserPromptSubmit => ProgressKind::TurnStarted,
                    HookEventKind::PreToolUse => ProgressKind::ToolStarted,
                    HookEventKind::PostToolUse
                    | HookEventKind::PostToolUseFailure
                    | HookEventKind::PermissionDenied => ProgressKind::ToolFinished,
                    _ => ProgressKind::PhaseChanged,
                });
            }
        }
        HookEffect::Progress { kind } => {
            if inner.hook.turn_end.is_none()
                && inner.phase != SessionPhase::Idle
                && inner.hook.activity != HookActivity::Waiting
            {
                inner.hook.activity = HookActivity::Working;
                inner.hook.waiting_reason = None;
                set_phase(inner, SessionPhase::Running, now);
                progress_to_record = Some(kind);
            }
        }
        HookEffect::Waiting { tool_name, reason } => {
            let is_duplicate = inner.hook.activity == HookActivity::Waiting
                && inner.hook.tool_name == tool_name
                && inner.hook.waiting_reason.as_deref() == Some(reason.as_str())
                && inner.phase == SessionPhase::Running;
            inner.hook.activity = HookActivity::Waiting;
            inner.hook.tool_name = tool_name;
            inner.hook.waiting_reason = Some(reason);
            inner.hook.permission_waiting =
                event.kind == HookEventKind::PermissionRequest && inner.worker != WorkerKind::Pi;
            inner.hook.permission_call_id = if inner.hook.permission_waiting {
                event.tool_call_id.clone()
            } else {
                None
            };
            let phase_changed = set_phase(inner, SessionPhase::Running, now);
            if !is_duplicate || phase_changed {
                progress_to_record = Some(ProgressKind::WaitingForInput);
            }
        }
        HookEffect::Done => {
            let already_done = inner.hook.turn_end.is_some() && inner.phase == SessionPhase::Idle;
            inner.hook.activity = HookActivity::Done;
            inner.hook.tool_name = None;
            inner.hook.active_tools.clear();
            inner.hook.waiting_reason = None;
            if inner.hook.turn_end.is_none() {
                inner.hook.turn_end = Some(event.kind);
                match inner.hook.pi_receipt_state {
                    PiReceiptState::Running => {
                        inner.hook.result_turn = candidate_turn;
                        inner.hook.pi_receipt_state = PiReceiptState::Idle;
                    }
                    PiReceiptState::Ambiguous if event.kind != HookEventKind::SessionEnd => {
                        inner.hook.pi_receipt_state = PiReceiptState::AmbiguousSettled;
                    }
                    _ => {}
                }
            }
            let phase_changed = set_phase(inner, SessionPhase::Idle, now);
            if !already_done || phase_changed {
                progress_to_record = Some(ProgressKind::TurnCompleted);
            }
        }
        HookEffect::RecordOnly => {}
    }

    inner.hook.last_event = Some(event.kind);
    inner.hook.last_event_at_ms = Some(now);
    inner.updated_at_ms = now;
    if let Some(kind) = progress_to_record {
        record_progress(inner, kind, now);
    }
}

pub(super) fn record_progress(inner: &mut SessionInner, kind: ProgressKind, now: u64) {
    inner.progress_revision = inner.progress_revision.saturating_add(1);
    inner.last_progress_kind = Some(kind);
    inner.last_progress_at_ms = Some(now);
}

pub(super) fn set_phase(inner: &mut SessionInner, phase: SessionPhase, now: u64) -> bool {
    if inner.phase != phase {
        inner.phase = phase;
        inner.phase_changed_at_ms = now;
        true
    } else {
        false
    }
}

/// Normalize a rendered VT100 screen for fallback progress detection when no
/// structured hook channel is active. Strips Braille spinner frames and
/// collapses transient whitespace so pure cursor/spinner/redraw frames produce
/// identical output.
pub(super) fn normalize_screen_content(screen: &str) -> String {
    let mut lines = Vec::new();
    for raw_line in screen.lines() {
        let cleaned: String = raw_line
            .chars()
            .filter(|ch| !('\u{2800}'..='\u{28ff}').contains(ch))
            .collect();
        let trimmed = cleaned.trim();
        if !trimmed.is_empty() {
            lines.push(trimmed.to_owned());
        }
    }
    lines.join("\n")
}

pub(super) fn phase_is_safe_for_orphan_cleanup(phase: SessionPhase) -> bool {
    phase == SessionPhase::Idle || phase_is_terminal(phase)
}

pub(super) fn parse_duration_env(name: &str, default: u64, min: u64, max: u64) -> Result<u64> {
    let Some(value) = env::var_os(name) else {
        return Ok(default);
    };
    let value = value
        .to_str()
        .with_context(|| format!("{name} must be valid Unicode"))?;
    let seconds = value
        .parse::<u64>()
        .with_context(|| format!("{name} must be an integer number of seconds"))?;
    if !(min..=max).contains(&seconds) {
        bail!("{name} must be between {min} and {max} seconds");
    }
    Ok(seconds)
}

pub(super) fn generate_provider_session_id() -> Result<String> {
    const HEX: &[u8; 16] = b"0123456789abcdef";
    let mut bytes = [0_u8; PROVIDER_SESSION_UUID_BYTES];
    getrandom::fill(&mut bytes).context("failed to generate the Grok provider session ID")?;
    bytes[6] = (bytes[6] & 0x0f) | 0x40;
    bytes[8] = (bytes[8] & 0x3f) | 0x80;

    let mut session_id = String::with_capacity(36);
    for (index, byte) in bytes.into_iter().enumerate() {
        if matches!(index, 4 | 6 | 8 | 10) {
            session_id.push('-');
        }
        session_id.push(HEX[usize::from(byte >> 4)] as char);
        session_id.push(HEX[usize::from(byte & 0x0f)] as char);
    }
    Ok(session_id)
}

pub(super) fn finalize_session(inner: &mut SessionInner, shutdown: bool) -> bool {
    let Some(phase) = completed_phase(
        inner.phase,
        inner.process_done,
        inner.reader_done,
        shutdown,
        inner.error.is_some(),
        inner.exit_code,
    ) else {
        return false;
    };
    let now = now_millis();
    if set_phase(inner, phase, now) {
        record_progress(inner, ProgressKind::PhaseChanged, now);
    }
    // The record is fully closed: clear the externally visible process id so a
    // naturally exited session never exposes a stale pid. The immutable
    // Session::scope_id keeps addressing the owned scope if a later close
    // still needs to verify or terminate it.
    inner.process_id = None;
    inner.updated_at_ms = now;
    true
}

pub(super) fn completed_phase(
    current: SessionPhase,
    process_done: bool,
    reader_done: bool,
    shutdown: bool,
    failed: bool,
    exit_code: Option<u32>,
) -> Option<SessionPhase> {
    if phase_is_terminal(current) {
        return None;
    }
    if !process_done {
        return None;
    }
    if shutdown {
        // An explicit close marks the scope terminated once the process is
        // verified gone; the PTY master is released right after so the reader
        // edge unblocks. Missing reader EOF does not keep the record half-open.
        Some(SessionPhase::Stopped)
    } else if !reader_done {
        None
    } else if failed || exit_code != Some(0) {
        Some(SessionPhase::Failed)
    } else {
        Some(SessionPhase::Exited)
    }
}

#[allow(clippy::too_many_arguments)]
pub(super) fn phase_after_output(
    worker: WorkerKind,
    current: SessionPhase,
    title: Option<&str>,
    title_updated: bool,
    hook_activity: HookActivity,
    process_done: bool,
    failed: bool,
    shutdown: bool,
) -> SessionPhase {
    if phase_is_terminal(current) || process_done || failed || shutdown {
        current
    } else if worker == WorkerKind::Pi && hook_activity == HookActivity::Done {
        SessionPhase::Idle
    } else if title_updated && let Some(phase) = phase_from_title(worker, title) {
        phase
    } else if hook_activity == HookActivity::Done {
        SessionPhase::Idle
    } else if hook_activity == HookActivity::Waiting || current == SessionPhase::Starting {
        SessionPhase::Running
    } else {
        current
    }
}

pub(super) fn record_error(inner: &mut SessionInner, message: String) {
    match &mut inner.error {
        Some(existing) => {
            existing.push_str("; ");
            existing.push_str(&message);
        }
        None => inner.error = Some(message),
    }
    inner.updated_at_ms = now_millis();
}

pub(super) fn wait_satisfied(inner: &mut SessionInner, condition: WaitCondition) -> bool {
    match condition {
        WaitCondition::Exit => phase_is_terminal(inner.phase),
        WaitCondition::TuiIdle => {
            if inner.error.is_some() {
                return false;
            }
            if inner.phase == SessionPhase::Idle {
                return true;
            }
            let quiet = now_millis().saturating_sub(
                inner
                    .last_output_at_ms
                    .unwrap_or(inner.updated_at_ms)
                    .max(inner.updated_at_ms),
            ) >= QUIET_IDLE_MILLISECONDS;
            if inner.phase == SessionPhase::Running
                && inner.worker != WorkerKind::Pi
                && !inner.structured_progress_seen
                && inner.hook.tool_name.is_none()
                && inner.title.is_none()
                && matches!(
                    inner.hook.activity,
                    HookActivity::Unknown | HookActivity::Working
                )
                && quiet
            {
                let now = now_millis();
                if set_phase(inner, SessionPhase::Idle, now) {
                    record_progress(inner, ProgressKind::TurnCompleted, now);
                }
                inner.updated_at_ms = now;
                return true;
            }
            false
        }
    }
}

pub(super) fn phase_is_active(phase: SessionPhase) -> bool {
    matches!(
        phase,
        SessionPhase::Starting | SessionPhase::Running | SessionPhase::Idle
    )
}

pub(super) fn phase_is_terminal(phase: SessionPhase) -> bool {
    matches!(
        phase,
        SessionPhase::Exited | SessionPhase::Failed | SessionPhase::Stopped
    )
}

/// Map the raw hook activity to what a client should observe, resolving
/// phase/hook conflicts by fixed priority: a terminal phase overrides a stale
/// in-flight hook (the hook stream died with the process), and an idle TUI
/// resolves a stale working hook to done.
pub(super) fn projected_activity(phase: SessionPhase, hook_activity: HookActivity) -> HookActivity {
    if phase_is_terminal(phase) {
        if matches!(hook_activity, HookActivity::Working | HookActivity::Waiting) {
            HookActivity::Unknown
        } else {
            hook_activity
        }
    } else if phase == SessionPhase::Idle && hook_activity == HookActivity::Working {
        HookActivity::Done
    } else {
        hook_activity
    }
}

pub(super) fn canonical_directory(path: &Path) -> Result<PathBuf> {
    let canonical = normalize_platform_path(
        path.canonicalize()
            .with_context(|| format!("failed to resolve working directory: {}", path.display()))?,
    );
    if !canonical.is_dir() {
        bail!(
            "working directory is not a directory: {}",
            canonical.display()
        );
    }
    Ok(canonical)
}

pub(super) fn ensure_allowed_root(cwd: &Path) -> Result<()> {
    let Some(value) = env::var_os("AGENT_BRIDGE_ALLOWED_ROOTS") else {
        return Ok(());
    };
    let mut roots = Vec::new();
    for root in env::split_paths(&value) {
        roots.push(normalize_platform_path(root.canonicalize().with_context(
            || format!("failed to resolve allowed root: {}", root.display()),
        )?));
    }
    if roots.iter().any(|root| cwd.starts_with(root)) {
        Ok(())
    } else {
        bail!(
            "working directory is outside AGENT_BRIDGE_ALLOWED_ROOTS: {}",
            cwd.display()
        )
    }
}

#[cfg(windows)]
pub(super) fn normalize_platform_path(path: PathBuf) -> PathBuf {
    let display = path.to_string_lossy();
    if let Some(rest) = display.strip_prefix(r"\\?\UNC\") {
        PathBuf::from(format!(r"\\{rest}"))
    } else if let Some(rest) = display.strip_prefix(r"\\?\") {
        PathBuf::from(rest)
    } else {
        path
    }
}

#[cfg(not(windows))]
pub(super) fn normalize_platform_path(path: PathBuf) -> PathBuf {
    path
}

pub(super) fn validate_prompt(prompt: Option<&str>) -> Result<()> {
    if let Some(prompt) = prompt {
        if prompt.trim().is_empty() {
            bail!("prompt must not be empty");
        }
        if prompt.len() > 128 * 1024 {
            bail!("prompt exceeds the 128 KiB limit");
        }
    }
    Ok(())
}

pub(super) fn validate_model(model: Option<&str>) -> Result<()> {
    if let Some(model) = model {
        if model.is_empty() || model.len() > 256 {
            bail!("model must contain between 1 and 256 bytes");
        }
        if !model
            .chars()
            .all(|character| character.is_ascii_alphanumeric() || "-_.:/".contains(character))
        {
            bail!("model contains unsupported characters");
        }
    }
    Ok(())
}

pub(super) fn raw_input_starts_turn(data: &[u8]) -> bool {
    data.iter().any(|byte| matches!(*byte, b'\r' | b'\n'))
}

pub(super) fn now_millis() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_millis()
        .min(u128::from(u64::MAX)) as u64
}
