#[cfg(unix)]
use std::os::unix::process::CommandExt;
#[cfg(not(windows))]
use std::process::{Command, Stdio};
use std::{env, path::PathBuf};
#[cfg(windows)]
use std::{os::windows::ffi::OsStrExt, path::Path};

use anyhow::{Context, Result};
#[cfg(windows)]
use windows_sys::Win32::{
    Foundation::{CloseHandle, ERROR_ACCESS_DENIED},
    System::Threading::{
        CREATE_BREAKAWAY_FROM_JOB, CREATE_NEW_PROCESS_GROUP, CREATE_NO_WINDOW, CreateProcessW,
        PROCESS_INFORMATION, STARTUPINFOW,
    },
};

pub(crate) fn global_binary() -> Option<PathBuf> {
    crate::install::Paths::discover()
        .ok()
        .map(|paths| paths.global_binary)
        .filter(|path| path.is_file())
}

pub(crate) fn start_detached_server() -> Result<()> {
    let executable = match global_binary() {
        Some(path) => path,
        None => env::current_exe().context("failed to locate agent-bridge executable")?,
    };
    spawn_server(executable)
}

#[cfg(windows)]
fn server_command_line(executable: &Path) -> Vec<u16> {
    "\"".encode_utf16()
        .chain(executable.as_os_str().encode_wide())
        .chain("\" __server\0".encode_utf16())
        .collect()
}

#[cfg(windows)]
fn detached_server_creation_flags() -> [u32; 2] {
    let base = CREATE_NO_WINDOW | CREATE_NEW_PROCESS_GROUP;
    [base | CREATE_BREAKAWAY_FROM_JOB, base]
}

#[cfg(windows)]
fn should_retry_without_breakaway(raw_os_error: Option<i32>) -> bool {
    raw_os_error == Some(ERROR_ACCESS_DENIED as i32)
}

#[cfg(windows)]
fn spawn_detached_with_desktop(
    application: &[u16],
    command_line_template: &[u16],
    desktop: Option<&mut [u16]>,
) -> std::io::Result<PROCESS_INFORMATION> {
    let mut startup = STARTUPINFOW {
        cb: std::mem::size_of::<STARTUPINFOW>() as u32,
        ..Default::default()
    };
    if let Some(buf) = desktop {
        startup.lpDesktop = buf.as_mut_ptr();
    }
    let flags = detached_server_creation_flags();
    let mut process = PROCESS_INFORMATION::default();
    let mut command_line = command_line_template.to_vec();
    let mut created = unsafe {
        CreateProcessW(
            application.as_ptr(),
            command_line.as_mut_ptr(),
            std::ptr::null(),
            std::ptr::null(),
            0,
            flags[0],
            std::ptr::null(),
            std::ptr::null(),
            &startup,
            &mut process,
        )
    };
    if created == 0 {
        let error = std::io::Error::last_os_error();
        if should_retry_without_breakaway(error.raw_os_error()) {
            eprintln!(
                "agent-bridge: Windows denied job breakaway; the runtime may stop with its host"
            );
            process = PROCESS_INFORMATION::default();
            command_line = command_line_template.to_vec();
            created = unsafe {
                CreateProcessW(
                    application.as_ptr(),
                    command_line.as_mut_ptr(),
                    std::ptr::null(),
                    std::ptr::null(),
                    0,
                    flags[1],
                    std::ptr::null(),
                    std::ptr::null(),
                    &startup,
                    &mut process,
                )
            };
        } else {
            return Err(error);
        }
    }
    if created == 0 {
        return Err(std::io::Error::last_os_error());
    }
    Ok(process)
}

#[cfg(windows)]
fn spawn_server(executable: PathBuf) -> Result<()> {
    let mut application = executable.as_os_str().encode_wide().collect::<Vec<_>>();
    application.push(0);
    let command_line_template = server_command_line(&executable);
    let process = if let Some(mut desktop) = super::desktop::preferred_default_desktop_wide() {
        match spawn_detached_with_desktop(&application, &command_line_template, Some(&mut desktop))
        {
            Ok(process) => process,
            Err(_) => spawn_detached_with_desktop(&application, &command_line_template, None)
                .context("failed to spawn runtime server")?,
        }
    } else {
        spawn_detached_with_desktop(&application, &command_line_template, None)
            .context("failed to spawn runtime server")?
    };
    unsafe {
        CloseHandle(process.hThread);
        CloseHandle(process.hProcess);
    }
    Ok(())
}

#[cfg(not(windows))]
fn spawn_server(executable: PathBuf) -> Result<()> {
    let mut command = Command::new(executable);
    command
        .arg("__server")
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null());
    // SAFETY: setsid is async-signal-safe and the callback does not access shared state.
    #[cfg(unix)]
    unsafe {
        command.pre_exec(|| {
            if libc::setsid() == -1 {
                Err(std::io::Error::last_os_error())
            } else {
                Ok(())
            }
        });
    }
    command.spawn().context("failed to spawn runtime server")?;
    Ok(())
}

#[cfg(all(test, windows))]
mod tests {
    use super::*;

    #[test]
    fn windows_detached_server_flags_try_breakaway_then_fallback() {
        let [with_breakaway, without_breakaway] = detached_server_creation_flags();
        assert_ne!(with_breakaway & CREATE_BREAKAWAY_FROM_JOB, 0);
        assert_eq!(without_breakaway & CREATE_BREAKAWAY_FROM_JOB, 0);
        assert_ne!(without_breakaway & CREATE_NO_WINDOW, 0);
        assert_ne!(without_breakaway & CREATE_NEW_PROCESS_GROUP, 0);
        assert!(should_retry_without_breakaway(Some(
            ERROR_ACCESS_DENIED as i32
        )));
        assert!(!should_retry_without_breakaway(Some(2)));
        assert!(!should_retry_without_breakaway(None));
    }

    #[test]
    fn server_command_preserves_the_global_path_as_one_argument() {
        let path = r"C:\应用 & Tools\O'Brien\agent-bridge.exe";
        let expected = format!("\"{path}\" __server\0");
        assert_eq!(
            server_command_line(path.as_ref()),
            expected.encode_utf16().collect::<Vec<_>>()
        );
    }
}
