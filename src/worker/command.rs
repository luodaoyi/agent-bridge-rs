#[cfg(unix)]
use std::os::unix::fs::OpenOptionsExt;
#[cfg(windows)]
use std::{
    collections::HashMap,
    process::Stdio,
    sync::{Mutex, OnceLock},
};
use std::{
    env,
    ffi::{OsStr, OsString},
    fs::{self, OpenOptions},
    io::Write,
    path::{Path, PathBuf},
};

use anyhow::{Context, Result, bail};
use portable_pty::CommandBuilder;

use crate::protocol::{CodexSandboxMode, WorkerKind};

pub(super) const PARENT_HOST_ENV_KEYS: &[&str] = &[
    "ANTIGRAVITY_CONVERSATION_ID",
    "ANTIGRAVITY_TRAJECTORY_ID",
    "ANTIGRAVITY_AGENT",
    "CODEX_THREAD_ID",
    "CODEX_SESSION_ID",
    "AGENT_BRIDGE_CLIENT_KIND",
    "AGENT_BRIDGE_CLIENT_SESSION_ID",
];

pub(crate) fn resolve_worker_bin(worker: WorkerKind) -> OsString {
    let (env_key, stem, fallback) = match worker {
        WorkerKind::Grok => ("GROK_BIN", "grok", default_grok_bin()),
        WorkerKind::Codex => ("CODEX_BIN", "codex", default_codex_bin()),
        WorkerKind::Pi => ("PI_BIN", "pi", default_pi_bin()),
        WorkerKind::Agy => return super::agy::resolve_agy_bin(),
        WorkerKind::OpenCode => return super::opencode::resolve_bin(),
        WorkerKind::Gemini => return super::gemini::resolve_bin(),
        WorkerKind::CursorAgent => return super::cursor_agent::resolve_bin(),
        WorkerKind::Kimi => return super::kimi::resolve_bin(),
    };
    if let Some(value) = env::var_os(env_key).filter(|value| !value.is_empty()) {
        return value;
    }
    #[cfg(windows)]
    if let Some(found) = find_in_windows_path(stem) {
        return found;
    }
    #[cfg(not(windows))]
    let _ = stem;
    fallback
}

#[cfg(windows)]
pub(super) fn find_in_windows_path(stem: &str) -> Option<OsString> {
    let path_env = env::var_os("PATH")?;
    for dir in env::split_paths(&path_env) {
        if dir.as_os_str().is_empty() {
            continue;
        }
        for ext in ["exe", "cmd", "bat"] {
            let candidate = dir.join(format!("{stem}.{ext}"));
            if candidate.is_file() {
                return Some(candidate.into_os_string());
            }
        }
    }
    None
}

pub(super) fn is_windows_cmd_script(path: &Path) -> bool {
    path.extension()
        .and_then(|ext| ext.to_str())
        .is_some_and(|ext| ext.eq_ignore_ascii_case("cmd") || ext.eq_ignore_ascii_case("bat"))
}

fn strip_enclosing_quotes(token: &str) -> &str {
    token
        .strip_prefix('"')
        .and_then(|rest| rest.strip_suffix('"'))
        .unwrap_or(token)
}

fn expand_cmd_dir_token(token: &str, cmd_dir: &Path) -> Option<PathBuf> {
    let unquoted = strip_enclosing_quotes(token.trim());
    for prefix in ["%~dp0\\", "%~dp0/", "%~dp0", "%dp0%\\", "%dp0%/", "%dp0%"] {
        if let Some(rest) = unquoted.strip_prefix(prefix) {
            let mut path = cmd_dir.to_path_buf();
            for component in rest.split(['\\', '/']) {
                if !component.is_empty() {
                    path.push(component);
                }
            }
            return Some(path);
        }
    }
    None
}

pub(crate) fn parse_windows_node_cmd_shim(
    cmd_dir: &Path,
    content: &str,
) -> Option<(OsString, Vec<OsString>)> {
    for raw_line in content.lines() {
        let line = raw_line.trim();
        if !line.contains("%*") || !line.to_ascii_lowercase().contains("node_modules") {
            continue;
        }
        let mut tokens = Vec::new();
        let mut current = String::new();
        let mut in_quotes = false;
        for ch in line.chars() {
            match ch {
                '"' => {
                    in_quotes = !in_quotes;
                    current.push(ch);
                }
                c if c.is_whitespace() && !in_quotes => {
                    if !current.is_empty() {
                        tokens.push(std::mem::take(&mut current));
                    }
                }
                c => current.push(c),
            }
        }
        if !current.is_empty() {
            tokens.push(current);
        }

        for token in tokens {
            let unquoted = strip_enclosing_quotes(&token);
            let lower = unquoted.to_ascii_lowercase();
            if !(lower.ends_with(".js") || lower.ends_with(".mjs") || lower.ends_with(".cjs")) {
                continue;
            }
            let script_path =
                expand_cmd_dir_token(unquoted, cmd_dir).unwrap_or_else(|| cmd_dir.join(unquoted));
            let local_node = cmd_dir.join("node.exe");
            let node_bin = if local_node.is_file() {
                local_node.into_os_string()
            } else {
                OsString::from("node.exe")
            };
            return Some((node_bin, vec![script_path.into_os_string()]));
        }
    }
    None
}

fn resolve_launch_target(bin: &OsStr) -> (OsString, Vec<OsString>) {
    let path = Path::new(bin);
    if !is_windows_cmd_script(path) {
        return (bin.to_os_string(), Vec::new());
    }
    if let (Some(cmd_dir), Ok(content)) = (path.parent(), fs::read_to_string(path))
        && let Some(resolved) = parse_windows_node_cmd_shim(cmd_dir, &content)
    {
        return resolved;
    }
    (
        OsString::from("cmd.exe"),
        vec![
            OsString::from("/d"),
            OsString::from("/c"),
            bin.to_os_string(),
        ],
    )
}

pub(crate) fn build_probe_command(bin: &OsStr) -> std::process::Command {
    let (program, prefix_args) = resolve_launch_target(bin);
    let mut command = std::process::Command::new(program);
    command.args(prefix_args);
    strip_parent_host_env_std(&mut command);
    command
}

pub(crate) fn default_grok_bin() -> OsString {
    if cfg!(windows) {
        OsString::from("grok.exe")
    } else {
        OsString::from("grok")
    }
}

pub(crate) fn default_codex_bin() -> OsString {
    if cfg!(windows) {
        OsString::from("codex.exe")
    } else {
        OsString::from("codex")
    }
}

pub(crate) fn default_pi_bin() -> OsString {
    if cfg!(windows) {
        OsString::from("pi.cmd")
    } else {
        OsString::from("pi")
    }
}

const PI_BRIDGE_EXTENSION: &str = include_str!("../../hooks/pi/agent-bridge-pi.mjs");

pub(crate) fn apply_pi_policy(command: &mut CommandBuilder, policy: &Path) -> Result<()> {
    let extension = ensure_pi_extension_in(
        &pi_bridge_extension_dir()?,
        "agent-bridge-policy.mjs",
        include_str!("../../hooks/pi-policy.mjs"),
    )?;
    append_pi_policy_args(command, policy, &extension);
    Ok(())
}

pub(super) fn append_pi_policy_args(command: &mut CommandBuilder, policy: &Path, extension: &Path) {
    for flag in [
        "--no-builtin-tools",
        "--no-extensions",
        "--no-mcp",
        "--no-skills",
        "--no-prompt-templates",
        "--no-themes",
        "--no-context-files",
        "--no-approve",
    ] {
        command.arg(flag);
    }
    command.arg("-e");
    command.arg(extension);
    command.arg("--audit-policy");
    command.arg(policy);
}

fn pi_bridge_extension_dir() -> Result<PathBuf> {
    #[cfg(unix)]
    {
        crate::transport::runtime_dir()
    }
    #[cfg(windows)]
    {
        let home = env::var_os("USERPROFILE")
            .filter(|value| !value.is_empty())
            .or_else(|| env::var_os("HOME").filter(|value| !value.is_empty()))
            .context("USERPROFILE and HOME are not set for Pi extension bridge")?;
        Ok(PathBuf::from(home).join(".agent-bridge"))
    }
    #[cfg(not(any(unix, windows)))]
    {
        bail!("unsupported platform for Pi extension bridge directory")
    }
}

pub(crate) fn ensure_pi_bridge_extension() -> Result<PathBuf> {
    let dir = pi_bridge_extension_dir()?;
    ensure_pi_bridge_extension_in(&dir)
}

pub(crate) fn ensure_pi_bridge_extension_in(dir: &Path) -> Result<PathBuf> {
    ensure_pi_extension_in(dir, "agent-bridge-pi.mjs", PI_BRIDGE_EXTENSION)
}

fn ensure_pi_extension_in(dir: &Path, name: &str, content: &str) -> Result<PathBuf> {
    if let Ok(meta) = fs::symlink_metadata(dir) {
        if meta.file_type().is_symlink() || !meta.is_dir() {
            bail!(
                "refusing to write Pi extension bridge into non-directory or symlink path: {}",
                dir.display()
            );
        }
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            if meta.permissions().mode() & 0o077 != 0 {
                bail!(
                    "refusing to write Pi extension bridge into group/world-accessible directory: {}",
                    dir.display()
                );
            }
        }
    } else {
        fs::create_dir_all(dir).with_context(|| {
            format!("failed to create Pi extension directory {}", dir.display())
        })?;
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            fs::set_permissions(dir, fs::Permissions::from_mode(0o700))
                .with_context(|| format!("failed to restrict permissions on {}", dir.display()))?;
        }
    }

    let target = dir.join(name);
    match fs::symlink_metadata(&target) {
        Ok(meta) => {
            if meta.file_type().is_symlink() || !meta.is_file() {
                bail!(
                    "refusing to overwrite symlink or non-regular Pi extension path: {}",
                    target.display()
                );
            }
            if fs::read_to_string(&target)
                .map(|existing| existing == content)
                .unwrap_or(false)
            {
                return Ok(target);
            }
        }
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => {}
        Err(error) => {
            return Err(error).with_context(|| {
                format!("failed to inspect Pi extension path {}", target.display())
            });
        }
    }

    let pid = std::process::id();
    for attempt in 0..16u32 {
        let tmp_path = dir.join(format!(".agent-bridge-pi.{pid}.{attempt}.tmp"));
        let mut options = OpenOptions::new();
        options.write(true).create_new(true);
        #[cfg(unix)]
        options.mode(0o600);
        let mut file = match options.open(&tmp_path) {
            Ok(file) => file,
            Err(error) if error.kind() == std::io::ErrorKind::AlreadyExists => continue,
            Err(error) => {
                return Err(error).with_context(|| {
                    format!(
                        "failed to create temporary Pi extension file {}",
                        tmp_path.display()
                    )
                });
            }
        };
        let write_result = file
            .write_all(content.as_bytes())
            .and_then(|_| file.flush());
        drop(file);
        if let Err(error) = write_result {
            let _ = fs::remove_file(&tmp_path);
            return Err(error).with_context(|| {
                format!(
                    "failed to write temporary Pi extension file {}",
                    tmp_path.display()
                )
            });
        }
        if let Err(error) = fs::rename(&tmp_path, &target) {
            let _ = fs::remove_file(&tmp_path);
            return Err(error).with_context(|| {
                format!("failed to install Pi extension at {}", target.display())
            });
        }
        return Ok(target);
    }
    bail!(
        "failed to allocate unique temporary Pi extension file in {}",
        dir.display()
    )
}

pub(crate) fn worker_bin_exists_for_launch(bin: &OsStr) -> bool {
    let path = Path::new(bin);
    if path.components().count() > 1 || path.is_absolute() {
        return path.is_file();
    }
    #[cfg(windows)]
    if path.extension().is_none()
        && let Some(stem) = path.to_str()
    {
        return find_in_windows_path(stem).is_some();
    }
    let Some(path_env) = env::var_os("PATH") else {
        return false;
    };
    for dir in env::split_paths(&path_env) {
        if dir.as_os_str().is_empty() {
            continue;
        }
        if dir.join(path).is_file() {
            return true;
        }
    }
    false
}

pub(crate) fn pi_missing_install_hint(bin: &OsStr) -> String {
    format!(
        "Pi Agent CLI not found ({}). Please install Pi Agent locally (e.g. `pnpm add -g @mariozechner/pi-coding-agent` or `npm install -g @mariozechner/pi-coding-agent`) and ensure `pi` is on PATH, or set PI_BIN.",
        bin.to_string_lossy()
    )
}

pub(crate) fn strip_parent_host_env(command: &mut CommandBuilder) {
    for key in PARENT_HOST_ENV_KEYS {
        command.env_remove(key);
    }
}

pub(crate) fn strip_parent_host_env_std(command: &mut std::process::Command) {
    for key in PARENT_HOST_ENV_KEYS {
        command.env_remove(key);
    }
}

#[cfg(windows)]
pub(crate) fn strip_parent_host_env_current_process() {
    for key in PARENT_HOST_ENV_KEYS {
        // SAFETY: Called from single-threaded `__windows-job-child` right before spawning the child worker.
        unsafe {
            env::remove_var(key);
        }
    }
}

#[cfg(any(windows, test))]
pub(crate) fn codex_help_supports_no_daemon(help_output: &str) -> bool {
    help_output
        .split_whitespace()
        .any(|token| token == "--no-daemon" || token.starts_with("--no-daemon,"))
}

#[cfg(windows)]
pub(crate) fn codex_supports_no_daemon(bin: &OsStr) -> bool {
    static CACHE: OnceLock<Mutex<HashMap<OsString, bool>>> = OnceLock::new();
    let cache = CACHE.get_or_init(|| Mutex::new(HashMap::new()));
    let key = bin.to_os_string();
    if let Ok(guard) = cache.lock()
        && let Some(&supported) = guard.get(&key)
    {
        return supported;
    }

    let mut command = build_probe_command(bin);
    command.arg("--help");
    command.stdin(Stdio::null());
    command.stdout(Stdio::piped());
    command.stderr(Stdio::piped());

    let supported = command.output().ok().is_some_and(|output| {
        output.status.success()
            && codex_help_supports_no_daemon(&String::from_utf8_lossy(&output.stdout))
    });

    if let Ok(mut guard) = cache.lock() {
        guard.insert(key, supported);
    }
    supported
}

#[cfg(any(not(windows), test))]
#[allow(clippy::too_many_arguments)]
pub(crate) fn build_worker_command(
    worker: WorkerKind,
    bin: &OsString,
    cwd: &Path,
    prompt: Option<&str>,
    model: Option<&str>,
    always_approve: bool,
    sandbox: Option<CodexSandboxMode>,
    dangerously_bypass: bool,
    provider_session_id: &str,
    state_dir: Option<&Path>,
) -> Result<CommandBuilder> {
    build_worker_command_with_options(
        worker,
        bin,
        cwd,
        prompt,
        model,
        always_approve,
        sandbox,
        dangerously_bypass,
        provider_session_id,
        state_dir,
        false,
    )
}

#[allow(clippy::too_many_arguments)]
pub(crate) fn build_worker_command_with_options(
    worker: WorkerKind,
    bin: &OsString,
    cwd: &Path,
    prompt: Option<&str>,
    model: Option<&str>,
    always_approve: bool,
    sandbox: Option<CodexSandboxMode>,
    dangerously_bypass: bool,
    provider_session_id: &str,
    state_dir: Option<&Path>,
    codex_no_daemon: bool,
) -> Result<CommandBuilder> {
    let (program, prefix_args) = resolve_launch_target(bin.as_os_str());
    let mut command = CommandBuilder::new(program);
    for arg in prefix_args {
        command.arg(arg);
    }
    command.cwd(cwd.as_os_str());
    command.env("TERM", "xterm-256color");
    command.env("COLORTERM", "truecolor");
    strip_parent_host_env(&mut command);

    match worker {
        WorkerKind::Grok => {
            if let Some(state_dir) = state_dir {
                command.env("GROK_HOME", state_dir.as_os_str());
            }
            command.arg("--session-id");
            command.arg(provider_session_id);
            if always_approve {
                command.arg("--always-approve");
            }
            if let Some(model) = model {
                command.arg("--model");
                command.arg(model);
            }
            if let Some(prompt) = prompt {
                command.arg(prompt);
            }
        }
        WorkerKind::Codex => {
            command.env("AGENT_BRIDGE_SESSION_ID", provider_session_id);
            command.env("AGENT_BRIDGE_WORKER", WorkerKind::Codex.as_str());
            if codex_no_daemon {
                command.arg("--no-daemon");
            }
            command.arg("-C");
            command.arg(cwd.as_os_str());
            if let Some(model) = model {
                command.arg("-m");
                command.arg(model);
            }
            if dangerously_bypass {
                command.arg("--dangerously-bypass-approvals-and-sandbox");
            } else {
                let effective_sandbox =
                    sandbox.or_else(|| always_approve.then_some(CodexSandboxMode::WorkspaceWrite));
                if let Some(mode) = effective_sandbox {
                    command.arg("-s");
                    command.arg(mode.as_cli_arg());
                }
                if always_approve {
                    command.arg("-a");
                    command.arg("never");
                }
            }
            if let Some(prompt) = prompt {
                command.arg(prompt);
            }
        }
        WorkerKind::Agy
        | WorkerKind::OpenCode
        | WorkerKind::Gemini
        | WorkerKind::CursorAgent
        | WorkerKind::Kimi => {
            bail!("{worker} worker requires the headless launch path")
        }
        WorkerKind::Pi => {
            command.env("AGENT_BRIDGE_SESSION_ID", provider_session_id);
            command.env("AGENT_BRIDGE_WORKER", WorkerKind::Pi.as_str());
            if let Ok(exe) = env::current_exe() {
                command.env("AGENT_BRIDGE_BIN", exe);
            }
            command.arg("--session-id");
            command.arg(provider_session_id);
            if let Some(ext_path) = state_dir {
                command.arg("-e");
                command.arg(ext_path);
            }
            if always_approve {
                command.arg("--approve");
            }
            if let Some(model) = model {
                command.arg("--model");
                command.arg(model);
            }
            if let Some(prompt) = prompt {
                command.arg(prompt);
            }
        }
    }

    Ok(command)
}
