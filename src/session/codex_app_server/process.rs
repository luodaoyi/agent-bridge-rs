use std::{
    io::{BufRead, BufReader, ErrorKind, Read, Write},
    path::Path,
    process::{Child, ChildStderr, ChildStdin, ChildStdout, Command, Stdio},
    sync::{Arc, Mutex, atomic::Ordering, mpsc::Receiver},
    thread,
};

use anyhow::{Context, Result};

use super::{
    driver::CodexAppServerControl, events::handle_incoming_message, protocol::parse_incoming_line,
};
use crate::session::Session;

const MAX_APP_SERVER_LINE_BYTES: usize = 16 * 1024 * 1024;
const MAX_STDERR_BYTES: usize = 8 * 1024;

pub(super) fn spawn_stderr_reader(mut stderr: ChildStderr, buf: Arc<Mutex<Vec<u8>>>) {
    thread::spawn(move || {
        let mut chunk = [0_u8; 2048];
        loop {
            match stderr.read(&mut chunk) {
                Ok(0) | Err(_) => return,
                Ok(read) => {
                    if let Ok(mut guard) = buf.lock() {
                        guard.extend_from_slice(&chunk[..read]);
                        if guard.len() > MAX_STDERR_BYTES {
                            let excess = guard.len() - MAX_STDERR_BYTES;
                            guard.drain(..excess);
                        }
                    }
                }
            }
        }
    });
}

pub(super) fn take_stderr_snippet(buf: &Arc<Mutex<Vec<u8>>>) -> String {
    buf.lock()
        .ok()
        .map(|guard| String::from_utf8_lossy(&guard).trim().to_owned())
        .unwrap_or_default()
}

pub(super) fn spawn_stdin_writer(
    session: Arc<Session>,
    mut stdin: ChildStdin,
    cmd_rx: Receiver<String>,
) {
    thread::spawn(move || {
        while let Ok(frame) = cmd_rx.recv() {
            if session.shutdown.load(Ordering::Acquire) {
                break;
            }
            if let Err(error) = stdin
                .write_all(frame.as_bytes())
                .and_then(|_| stdin.write_all(b"\n"))
                .and_then(|_| stdin.flush())
            {
                if !session.shutdown.load(Ordering::Acquire) {
                    session.mark_writer_error(format!(
                        "failed to write Codex app-server input: {error}"
                    ));
                }
                break;
            }
        }
        drop(stdin);
    });
}

pub(super) fn spawn_child_waiter(
    session: Arc<Session>,
    control: Arc<CodexAppServerControl>,
    mut child: Child,
) {
    thread::spawn(move || match child.wait() {
        Ok(status) => {
            control.handshake.mark_closed();
            session.mark_exit(status.code().unwrap_or(1) as u32);
        }
        Err(error) => {
            control.handshake.mark_closed();
            session.mark_wait_error(format!(
                "failed while waiting for Codex app-server: {error}"
            ));
        }
    });
}

pub(super) fn spawn_stdout_reader(
    session: Arc<Session>,
    control: Arc<CodexAppServerControl>,
    stdout: ChildStdout,
) {
    thread::spawn(move || {
        let mut reader = BufReader::new(stdout);
        loop {
            match read_bounded_line(&mut reader, MAX_APP_SERVER_LINE_BYTES) {
                Ok(None) => {
                    control.handshake.mark_closed();
                    session.mark_reader_done();
                    return;
                }
                Ok(Some(line)) => {
                    let trimmed = line.trim();
                    if trimmed.is_empty() {
                        continue;
                    }
                    match parse_incoming_line(trimmed) {
                        Ok(message) => handle_incoming_message(&session, &control, message),
                        Err(error) => {
                            let msg = format!("invalid Codex app-server JSON message: {error}");
                            session.append_output(format!("\x1b[31m{msg}\x1b[0m\r\n").into_bytes());
                        }
                    }
                }
                Err(error) => {
                    control.handshake.mark_closed();
                    session.mark_reader_error(format!(
                        "failed to read Codex app-server output: {error}"
                    ));
                    return;
                }
            }
        }
    });
}

fn read_bounded_line(
    reader: &mut impl BufRead,
    max_bytes: usize,
) -> std::io::Result<Option<String>> {
    let mut buf = Vec::new();
    loop {
        let available = match reader.fill_buf() {
            Ok(data) => data,
            Err(error) if error.kind() == ErrorKind::Interrupted => continue,
            Err(error) => return Err(error),
        };
        if available.is_empty() {
            if buf.is_empty() {
                return Ok(None);
            }
            return String::from_utf8(buf)
                .map(Some)
                .map_err(|e| std::io::Error::new(ErrorKind::InvalidData, e));
        }
        if let Some(pos) = available.iter().position(|&b| b == b'\n') {
            if buf.len().saturating_add(pos) > max_bytes {
                return Err(std::io::Error::new(
                    ErrorKind::InvalidData,
                    "Codex app-server JSON line exceeds maximum length",
                ));
            }
            buf.extend_from_slice(&available[..pos]);
            reader.consume(pos + 1);
            if buf.last() == Some(&b'\r') {
                buf.pop();
            }
            return String::from_utf8(buf)
                .map(Some)
                .map_err(|e| std::io::Error::new(ErrorKind::InvalidData, e));
        }
        if buf.len().saturating_add(available.len()) > max_bytes {
            return Err(std::io::Error::new(
                ErrorKind::InvalidData,
                "Codex app-server JSON line exceeds maximum length",
            ));
        }
        buf.extend_from_slice(available);
        let consumed = available.len();
        reader.consume(consumed);
    }
}

#[cfg(unix)]
pub(super) fn spawn_unix_app_server(
    program: &std::ffi::OsStr,
    args: &[std::ffi::OsString],
    cwd: &Path,
) -> Result<(Child, u32, u32)> {
    use std::os::unix::process::CommandExt;

    let mut command = Command::new(program);
    command
        .args(args)
        .current_dir(cwd)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    crate::worker::strip_parent_host_env_std(&mut command);
    // SAFETY: `setsid` runs in the forked child before exec so termination can
    // address the whole process group via `-scope_id`.
    unsafe {
        command.pre_exec(|| {
            if libc::setsid() == -1 {
                return Err(std::io::Error::last_os_error());
            }
            Ok(())
        });
    }
    let child = command
        .spawn()
        .context("failed to start Codex app-server process")?;
    let pid = child.id();
    Ok((child, pid, pid))
}

#[cfg(windows)]
pub(super) fn spawn_windows_app_server(
    program: &std::ffi::OsStr,
    args: &[std::ffi::OsString],
    cwd: &Path,
) -> Result<(Child, u32, u32, crate::session::process::WindowsJob)> {
    use std::os::windows::{io::AsRawHandle, process::CommandExt};

    use crate::session::{
        WINDOWS_LAUNCH_HANDSHAKE_TIMEOUT_MS,
        process::{WindowsJob, WindowsLaunchGate},
    };

    let gate = WindowsLaunchGate::create()?;
    let job = WindowsJob::create().context("failed to create the Windows worker Job Object")?;
    let executable =
        std::env::current_exe().context("failed to locate the agent-bridge executable")?;
    let mut command = Command::new(executable);
    command
        .current_dir(cwd)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .creation_flags(windows_sys::Win32::System::Threading::CREATE_NO_WINDOW)
        .arg("__windows-job-child")
        .arg(&gate.event_name)
        .arg(&gate.pid_report_name)
        .arg(program)
        .args(args);
    crate::worker::strip_parent_host_env_std(&mut command);
    let mut child = command
        .spawn()
        .context("failed to start gated Codex app-server launcher")?;
    let launcher_pid = child.id();
    let launch = (|| {
        let handle = child.as_raw_handle();
        job.assign_process(handle)
            .context("failed to assign Codex app-server launcher to its Job Object")?;
        gate.signal()
            .context("failed to release the Windows launch gate")?;
        gate.wait_for_worker_pid(WINDOWS_LAUNCH_HANDSHAKE_TIMEOUT_MS, Some(handle))
            .context("the Windows launcher did not report the Codex app-server PID")
    })();
    match launch {
        Ok(worker_pid) => Ok((child, launcher_pid, worker_pid, job)),
        Err(error) => {
            let _ = job.terminate(crate::session::process::TerminationLevel::Kill);
            let _ = child.kill();
            let _ = child.wait();
            Err(error)
        }
    }
}
