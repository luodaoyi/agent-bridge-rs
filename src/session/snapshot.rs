use super::*;

impl Session {
    pub(super) fn state(&self) -> Result<SessionState> {
        self.state_with_screen(true)
    }

    pub(super) fn state_without_screen(&self) -> Result<SessionState> {
        self.state_with_screen(false)
    }

    fn state_with_screen(&self, include_screen: bool) -> Result<SessionState> {
        let inner = self
            .inner
            .lock()
            .map_err(|_| anyhow::anyhow!("session state lock was poisoned"))?;
        Ok(inner.to_state_with_screen(
            now_millis(),
            self.cleanup_claimed.load(Ordering::Acquire),
            include_screen,
        ))
    }

    /// Next pure time-based client lease transition for this session, if any.
    /// Returns only a future deadline so waiters do not spin after the transition
    /// has already been observed via a subsequent list/show.
    pub(super) fn next_lifecycle_deadline_ms(&self, now: u64) -> Result<Option<u64>> {
        let inner = self
            .inner
            .lock()
            .map_err(|_| anyhow::anyhow!("session state lock was poisoned"))?;
        Ok(inner.next_lifecycle_deadline_ms(now, self.cleanup_claimed.load(Ordering::Acquire)))
    }
}

impl SessionInner {
    #[cfg(test)]
    pub(super) fn to_state(&self, now: u64, cleanup_claimed: bool) -> SessionState {
        self.to_state_with_screen(now, cleanup_claimed, true)
    }

    pub(super) fn to_state_with_screen(
        &self,
        now: u64,
        cleanup_claimed: bool,
        include_screen: bool,
    ) -> SessionState {
        let screen = self.parser.screen();
        let (rows, cols) = screen.size();
        let (screen_text, screen_ansi_base64) = if include_screen {
            (
                Some(screen.contents()),
                BASE64.encode(screen.contents_formatted()),
            )
        } else {
            (None, String::new())
        };
        let (client_state, client_last_seen_at_ms, orphaned_at_ms, auto_close_at_ms) =
            self.client_lifecycle(now, cleanup_claimed);
        let outcome = self.outcome();
        SessionState {
            session: self.session.clone(),
            worker: self.worker,
            client_kind: self.client_kind,
            owner: self.owner.clone(),
            client_session_id: self.client_session_id.clone(),
            client_state,
            client_lease_ms: self
                .client_lease
                .as_ref()
                .map(|_| self.orphan_policy.lease_ms),
            orphan_grace_ms: self
                .client_lease
                .as_ref()
                .map(|_| self.orphan_policy.grace_ms),
            client_last_seen_at_ms,
            orphaned_at_ms,
            auto_close_at_ms,
            phase: self.phase,
            cwd: self.cwd.clone(),
            model: self.model.clone(),
            launch: self.launch.clone(),
            outcome,
            result_turn: self.result_turn(outcome),
            always_approve: self.always_approve,
            sandbox: self.sandbox,
            dangerously_bypass: self.dangerously_bypass,
            process_id: self.process_id,
            created_at_ms: self.created_at_ms,
            updated_at_ms: self.updated_at_ms,
            exit_code: self.exit_code,
            error: self.error.clone(),
            title: self.title.clone(),
            screen: screen_text,
            rows,
            cols,
            screen_ansi_base64,
            last_cursor: self.next_cursor,
            progress_revision: self.progress_revision,
            last_progress_kind: self.last_progress_kind,
            last_progress_at_ms: self.last_progress_at_ms,
            last_output_at_ms: self.last_output_at_ms,
            activity: projected_activity(self.phase, self.hook.activity),
            hook_event: self.hook.last_event,
            hook_at_ms: self.hook.last_event_at_ms,
            tool_name: self.hook.tool_name.clone(),
            waiting_reason: self.hook.waiting_reason.clone(),
        }
    }

    pub(super) fn next_lifecycle_deadline_ms(
        &self,
        now: u64,
        cleanup_claimed: bool,
    ) -> Option<u64> {
        if cleanup_claimed {
            return None;
        }
        let lease = self.client_lease.as_ref()?;
        let last_seen = lease.load(Ordering::Acquire);
        let lease_expires_at = last_seen.saturating_add(self.orphan_policy.lease_ms);
        // Connected while now < lease_expires_at; at equality the state has already
        // flipped. Schedule wake at lease_expires_at so the due send observes the
        // new Disconnected/Orphaned state (not a second Connected snapshot).
        if now < lease_expires_at {
            Some(lease_expires_at)
        } else {
            None
        }
    }

    pub(super) fn client_lifecycle(
        &self,
        now: u64,
        cleanup_claimed: bool,
    ) -> (ClientLeaseState, Option<u64>, Option<u64>, Option<u64>) {
        let Some(lease) = self.client_lease.as_ref() else {
            return (ClientLeaseState::Unmanaged, None, None, None);
        };
        let last_seen = lease.load(Ordering::Acquire);
        let lease_expires_at = last_seen.saturating_add(self.orphan_policy.lease_ms);
        if cleanup_claimed {
            return (ClientLeaseState::Closing, Some(last_seen), None, None);
        }
        // Inclusive expiry: Connected only strictly before lease_expires_at.
        if now < lease_expires_at {
            return (ClientLeaseState::Connected, Some(last_seen), None, None);
        }
        if !phase_is_safe_for_orphan_cleanup(self.phase) {
            return (ClientLeaseState::Disconnected, Some(last_seen), None, None);
        }
        let orphaned_at = lease_expires_at.max(self.phase_changed_at_ms);
        let auto_close_at = orphaned_at.saturating_add(self.orphan_policy.grace_ms);
        (
            ClientLeaseState::Orphaned,
            Some(last_seen),
            Some(orphaned_at),
            Some(auto_close_at),
        )
    }

    pub(super) fn orphan_cleanup_due(&self, now: u64) -> bool {
        let (_, _, _, auto_close_at) = self.client_lifecycle(now, false);
        auto_close_at.is_some_and(|deadline| now >= deadline)
    }

    fn outcome(&self) -> Option<SessionOutcome> {
        let outcome = if self.phase == SessionPhase::Stopped {
            SessionOutcome::Stopped
        } else if self.phase == SessionPhase::Failed
            || (self.process_done && self.exit_code.is_some_and(|code| code != 0))
        {
            SessionOutcome::ProcessFailed
        } else if self.process_done || self.phase == SessionPhase::Exited {
            SessionOutcome::ProcessExited
        } else if self.hook.activity == HookActivity::Waiting {
            if self.hook.permission_waiting {
                SessionOutcome::PermissionWaiting
            } else {
                SessionOutcome::InputWaiting
            }
        } else if let Some(event) = self.hook.turn_end {
            match event {
                HookEventKind::Stop => match self.hook.pi_receipt_state {
                    PiReceiptState::Ambiguous | PiReceiptState::AmbiguousSettled => {
                        SessionOutcome::SettledUnconfirmed
                    }
                    _ => SessionOutcome::TurnCompleted,
                },
                HookEventKind::StopFailure => SessionOutcome::TurnFailed,
                HookEventKind::Interrupt => SessionOutcome::TurnInterrupted,
                _ => SessionOutcome::SettledUnconfirmed,
            }
        } else if self.phase == SessionPhase::Idle {
            SessionOutcome::PtyIdle
        } else {
            return None;
        };
        Some(outcome)
    }

    fn result_turn(&self, outcome: Option<SessionOutcome>) -> Option<NonZeroU32> {
        self.hook
            .result_turn
            .filter(|_| outcome == Some(SessionOutcome::TurnCompleted))
    }

    pub(super) fn wait_result(
        &self,
        condition: WaitCondition,
        satisfied: bool,
        timed_out: bool,
        blocked_reason: Option<&str>,
        wait_reason: Option<WaitReason>,
    ) -> WaitResult {
        let now = now_millis();
        let since_last_progress_ms = self.last_progress_at_ms.map(|at| now.saturating_sub(at));
        let outcome = if wait_reason == Some(WaitReason::WaitingForInput)
            && self.hook.activity != HookActivity::Waiting
        {
            Some(SessionOutcome::InputWaiting)
        } else {
            self.outcome()
        };
        WaitResult {
            session: self.session.clone(),
            condition,
            satisfied,
            timed_out,
            stalled: false,
            progress_revision: self.progress_revision,
            runtime_restarted: None,
            phase: self.phase,
            exit_code: self.exit_code,
            blocked_reason: blocked_reason.map(str::to_owned),
            wait_reason,
            outcome,
            result_turn: self.result_turn(outcome),
            last_progress_kind: self.last_progress_kind,
            since_last_progress_ms,
            tool_name: self.hook.tool_name.clone(),
            activity: Some(projected_activity(self.phase, self.hook.activity)),
        }
    }
}
