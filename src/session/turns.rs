use std::{
    fs,
    path::{Path, PathBuf},
};

use anyhow::{Context, Result, bail};

use super::*;
use crate::protocol::{MAX_READ_LIMIT, TURN_OUTPUT_SOURCE_PI, TurnOutputResult};

pub(super) fn create_session_turns_dir(provider_session_id: &str) -> Result<PathBuf> {
    let base = turns_base_dir()?;
    ensure_private_dir(&base)?;
    let session_dir = base.join(provider_session_id);
    ensure_private_dir(&session_dir)?;
    Ok(session_dir)
}

fn turns_base_dir() -> Result<PathBuf> {
    #[cfg(unix)]
    {
        Ok(crate::transport::runtime_dir()?.join("turns"))
    }
    #[cfg(windows)]
    {
        Ok(env::temp_dir().join("agent-bridge-runtime").join("turns"))
    }
    #[cfg(not(any(unix, windows)))]
    {
        bail!("unsupported platform for Pi turns directory")
    }
}

fn ensure_private_dir(dir: &Path) -> Result<()> {
    match fs::symlink_metadata(dir) {
        Ok(meta) => {
            if meta.file_type().is_symlink() || !meta.is_dir() {
                bail!(
                    "refusing to use symlink or non-directory path for Pi turns: {}",
                    dir.display()
                );
            }
            #[cfg(unix)]
            {
                use std::os::unix::fs::PermissionsExt;
                if meta.permissions().mode() & 0o077 != 0 {
                    bail!(
                        "refusing to use group/world-accessible Pi turns directory: {}",
                        dir.display()
                    );
                }
            }
            Ok(())
        }
        Err(error) if error.kind() == ErrorKind::NotFound => {
            fs::create_dir_all(dir).with_context(|| {
                format!("failed to create Pi turns directory {}", dir.display())
            })?;
            #[cfg(unix)]
            {
                use std::os::unix::fs::PermissionsExt;
                fs::set_permissions(dir, fs::Permissions::from_mode(0o700)).with_context(|| {
                    format!("failed to restrict permissions on {}", dir.display())
                })?;
            }
            Ok(())
        }
        Err(error) => Err(error)
            .with_context(|| format!("failed to inspect Pi turns directory {}", dir.display())),
    }
}

fn parse_turn_file_number(name: &str) -> Option<u32> {
    let number = name.strip_prefix("turn-")?.strip_suffix(".txt")?;
    let parsed: u32 = number.parse().ok()?;
    (parsed >= 1).then_some(parsed)
}

pub(super) fn list_available_turns(dir: &Path) -> Result<Vec<u32>> {
    let entries = fs::read_dir(dir)
        .with_context(|| format!("failed to read Pi turns directory {}", dir.display()))?;
    let mut turns = Vec::new();
    for entry in entries {
        let entry = entry?;
        let Ok(file_type) = entry.file_type() else {
            continue;
        };
        if !file_type.is_file() {
            continue;
        }
        if let Some(name) = entry.file_name().to_str()
            && let Some(turn) = parse_turn_file_number(name)
        {
            turns.push(turn);
        }
    }
    turns.sort_unstable();
    turns.dedup();
    Ok(turns)
}

pub(super) fn read_turn_output_from_dir(
    dir: &Path,
    session_handle: &str,
    turn: Option<u32>,
    offset: u64,
    limit: usize,
) -> Result<TurnOutputResult> {
    if turn == Some(0) {
        bail!("output turn must be at least 1");
    }
    let limit = limit.clamp(1, MAX_READ_LIMIT as usize);
    let available_turns = list_available_turns(dir)?;
    let Some(&latest_turn) = available_turns.last() else {
        bail!(
            "session {session_handle} has no completed turn transcript yet (show only returns the current screen; raw terminal stream is available via read)"
        );
    };
    let target_turn = match turn {
        Some(requested) => {
            if !available_turns.contains(&requested) {
                let available = available_turns
                    .iter()
                    .map(u32::to_string)
                    .collect::<Vec<_>>()
                    .join(", ");
                bail!(
                    "turn {requested} is not available for session {session_handle}; available turns: [{available}]"
                );
            }
            requested
        }
        None => latest_turn,
    };
    let path = dir.join(format!("turn-{target_turn}.txt"));
    let meta = fs::symlink_metadata(&path)
        .with_context(|| format!("failed to inspect turn transcript {}", path.display()))?;
    if meta.file_type().is_symlink() || !meta.is_file() {
        bail!(
            "refusing to read symlink or non-regular turn transcript {}",
            path.display()
        );
    }
    let content = fs::read_to_string(&path)
        .with_context(|| format!("failed to read turn transcript {}", path.display()))?;
    let total_bytes = content.len() as u64;
    if offset > total_bytes {
        bail!(
            "output offset {offset} is beyond total byte length {total_bytes} for turn {target_turn}"
        );
    }
    let start = offset as usize;
    if start < content.len() && !content.is_char_boundary(start) {
        bail!(
            "output offset {offset} is not on a UTF-8 character boundary; use next_offset from the previous page"
        );
    }
    let end = if start == content.len() {
        start
    } else {
        let raw_end = start.saturating_add(limit).min(content.len());
        if raw_end == content.len() {
            raw_end
        } else {
            let mut boundary = raw_end;
            while boundary > start && !content.is_char_boundary(boundary) {
                boundary -= 1;
            }
            if boundary == start {
                let ch_len = content[start..].chars().next().map_or(0, char::len_utf8);
                bail!(
                    "output limit {limit} is smaller than the next UTF-8 character ({ch_len} bytes)"
                );
            }
            boundary
        }
    };
    let slice = &content[start..end];
    let next_offset = end as u64;
    Ok(TurnOutputResult {
        session: session_handle.to_owned(),
        turn: target_turn,
        available_turns,
        source: TURN_OUTPUT_SOURCE_PI.to_owned(),
        offset,
        next_offset,
        total_bytes,
        text: slice.to_owned(),
        eof: next_offset == total_bytes,
    })
}

impl Session {
    pub(super) fn worker(&self) -> WorkerKind {
        self.inner
            .lock()
            .map(|inner| inner.worker)
            .unwrap_or(WorkerKind::Codex)
    }

    pub(super) fn created_at_ms(&self) -> Result<u64> {
        Ok(self
            .inner
            .lock()
            .map_err(|_| anyhow::anyhow!("session state lock was poisoned"))?
            .created_at_ms)
    }

    pub(super) fn is_active_codex_matching_cwd(&self, expected_cwd: &Path) -> bool {
        if self.codex_app_server.is_some() {
            return false;
        }
        let Ok(inner) = self.inner.lock() else {
            return false;
        };
        inner.worker == WorkerKind::Codex
            && phase_is_active(inner.phase)
            && normalize_platform_path(PathBuf::from(&inner.cwd)) == expected_cwd
    }

    pub(super) fn has_owner(&self, owner: &str) -> Result<bool> {
        Ok(self
            .inner
            .lock()
            .map_err(|_| anyhow::anyhow!("session state lock was poisoned"))?
            .owner
            .as_deref()
            == Some(owner))
    }

    pub(super) fn has_client(&self, client_session_id: &str) -> Result<bool> {
        Ok(self
            .inner
            .lock()
            .map_err(|_| anyhow::anyhow!("session state lock was poisoned"))?
            .client_session_id
            .as_deref()
            == Some(client_session_id))
    }

    pub(super) fn client_session_id(&self) -> Result<Option<String>> {
        Ok(self
            .inner
            .lock()
            .map_err(|_| anyhow::anyhow!("session state lock was poisoned"))?
            .client_session_id
            .clone())
    }

    pub(super) fn read_turn_output(
        &self,
        turn: Option<u32>,
        offset: u64,
        limit: usize,
    ) -> Result<TurnOutputResult> {
        let (handle, worker) = {
            let inner = self
                .inner
                .lock()
                .map_err(|_| anyhow::anyhow!("session state lock was poisoned"))?;
            (inner.session.clone(), inner.worker)
        };
        if worker != WorkerKind::Pi && !worker.is_headless() && self.codex_app_server.is_none() {
            bail!(
                "structured turn output is only available for Pi, Codex app-server, OpenCode, AGY, and DSH sessions (session {handle} is {worker}; show only captures the current screen, use read for raw terminal output)"
            );
        }
        let Some(dir) = self.turns_dir.as_deref() else {
            bail!(
                "session {handle} does not have a turn output directory configured (use read for raw terminal output)"
            );
        };
        let mut output = read_turn_output_from_dir(dir, &handle, turn, offset, limit)?;
        if self.codex_app_server.is_some() {
            output.source = crate::protocol::TURN_OUTPUT_SOURCE_CODEX_APP_SERVER.to_owned();
        } else if let Some(source) = worker.headless_result_source() {
            output.source = source.to_owned();
        }
        Ok(output)
    }
}

impl Drop for Session {
    fn drop(&mut self) {
        if let Some(dir) = self.turns_dir.take() {
            let _ = fs::remove_dir_all(dir);
        }
    }
}
