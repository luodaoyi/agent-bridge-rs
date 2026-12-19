mod help;
mod output;
mod parse;
mod wait;

#[cfg(test)]
mod tests;

#[cfg(windows)]
use std::ffi::OsString;
use std::{
    env,
    io::{self, Write},
    process::Command,
};

use anyhow::{Context, Result, bail};
use serde::Serialize;

use crate::{
    hooks::{self, HooksTarget},
    install::{self, InstallTarget},
    protocol::{
        CodexSandboxMode, LaunchEffort, Request, ResponseEnvelope, ResponseResult, ServerInfo,
        WaitCondition, WorkerKind,
    },
    server, terminal_gui, transport, tui, worker,
};

use help::{print_command_help, print_help};
use output::OutputCommandOptions;
use parse::parse_args;

struct TerminalOptions {
    session: Option<String>,
    worker: Option<WorkerKind>,
    cwd: Option<String>,
    prompt: Option<String>,
    model: Option<String>,
    effort: Option<LaunchEffort>,
    owner: Option<String>,
    always_approve: bool,
    sandbox: Option<CodexSandboxMode>,
    dangerously_bypass: bool,
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
enum DoctorTarget {
    All,
    Grok,
    Codex,
    Pi,
    Agy,
    OpenCode,
    Gemini,
    CursorAgent,
    Copilot,
}

impl std::str::FromStr for DoctorTarget {
    type Err = anyhow::Error;

    fn from_str(value: &str) -> Result<Self> {
        match value.trim().to_ascii_lowercase().as_str() {
            "all" => Ok(Self::All),
            "grok" => Ok(Self::Grok),
            "codex" => Ok(Self::Codex),
            "pi" => Ok(Self::Pi),
            "agy" => Ok(Self::Agy),
            "opencode" => Ok(Self::OpenCode),
            "gemini" => Ok(Self::Gemini),
            "cursor-agent" => Ok(Self::CursorAgent),
            "copilot" => Ok(Self::Copilot),
            other => bail!(
                "unsupported doctor worker target: {other}; expected 'all', 'grok', 'codex', 'pi', 'agy', 'opencode', 'gemini', 'cursor-agent', or 'copilot'"
            ),
        }
    }
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub(super) enum WaitTimeoutPolicy {
    StallMs(u64),
    WallMs(u64),
    NoTimeout,
}

enum Action {
    Rpc {
        request: Request,
        auto_start: bool,
    },
    Wait {
        session: String,
        condition: WaitCondition,
        policy: WaitTimeoutPolicy,
    },
    Output(OutputCommandOptions),
    Terminal(TerminalOptions),
    Hooks {
        action: HooksAction,
        target: HooksTarget,
    },
    ServerUi,
    Doctor(DoctorTarget),
    Help,
    CommandHelp(String),
    Version,
    Tui,
    Install(InstallTarget),
    InstallStatus,
    Uninstall(InstallTarget),
    InternalHook(WorkerKind),
    InternalServer,
    #[cfg(windows)]
    InternalWindowsJobChild(Vec<OsString>),
}

enum HooksAction {
    Install,
    Status,
    Uninstall,
}

pub(super) fn main() {
    let exit_code = match run() {
        Ok(exit_code) => exit_code,
        Err(error) => {
            eprintln!("agent-bridge: {error:#}");
            1
        }
    };
    std::process::exit(exit_code);
}

fn run() -> Result<i32> {
    match parse_args(env::args_os().skip(1).collect())? {
        Action::Rpc {
            request,
            auto_start,
        } => {
            let response = match request {
                Request::ServerStatus if auto_start => start_runtime()?,
                Request::Create { .. } => create_session(request)?,
                _ => transport::call(request, auto_start)?,
            };
            write_json(&response)?;
            Ok(if response.ok { 0 } else { 1 })
        }
        Action::Wait {
            session,
            condition,
            policy,
        } => {
            let response = wait::execute_wait(&session, condition, policy)?;
            write_json(&response)?;
            Ok(if response.ok { 0 } else { 1 })
        }
        Action::Output(options) => {
            let response = output::execute_output(options)?;
            write_json(&response)?;
            Ok(if response.is_ok() { 0 } else { 1 })
        }
        Action::Terminal(options) => {
            let session = terminal_session(options)?;
            terminal_gui::run(session)?;
            Ok(0)
        }
        Action::Hooks { action, target } => {
            let status = match action {
                HooksAction::Install => hooks::install_target(target)?,
                HooksAction::Status => hooks::status_target(target)?,
                HooksAction::Uninstall => hooks::uninstall_target(target)?,
            };
            write_json(&status)?;
            Ok(0)
        }
        Action::ServerUi => server_ui(),
        Action::Doctor(target) => doctor(target),
        Action::Tui => {
            tui::run()?;
            Ok(0)
        }
        Action::Install(target) => match install::apply(target) {
            Ok(result) => {
                eprintln!("安装成功：{}", result.display());
                Ok(0)
            }
            Err(error) => {
                eprintln!("安装失败：{error:#}");
                Ok(1)
            }
        },
        Action::InstallStatus => {
            let paths = install::Paths::discover()?;
            let status = install::status(&paths)?;
            write_json(&status)?;
            Ok(0)
        }
        Action::Uninstall(target) => match install::uninstall(target) {
            Ok(true) => {
                eprintln!("卸载成功：已移除 agent-bridge Hooks 配置");
                Ok(0)
            }
            Ok(false) => {
                eprintln!("未找到本工具的 Hooks 配置");
                Ok(0)
            }
            Err(error) => {
                eprintln!("卸载失败：{error:#}");
                Ok(1)
            }
        },
        Action::Help => {
            print_help();
            Ok(0)
        }
        Action::CommandHelp(command) => {
            print_command_help(&command);
            Ok(0)
        }
        Action::Version => {
            println!("agent-bridge {}", env!("CARGO_PKG_VERSION"));
            Ok(0)
        }
        Action::InternalHook(worker) => {
            hooks::run_ingress_fail_open(worker);
            Ok(0)
        }
        Action::InternalServer => {
            server::run()?;
            Ok(0)
        }
        #[cfg(windows)]
        Action::InternalWindowsJobChild(arguments) => {
            crate::session::run_windows_job_child(arguments)
        }
    }
}

fn should_upgrade_runtime(info: &ServerInfo) -> bool {
    info.upgrade_available
}

fn start_runtime() -> Result<ResponseEnvelope> {
    let status = transport::call(Request::ServerStatus, true)?;
    let Some(ResponseResult::ServerInfo(info)) = &status.result else {
        ensure_success(&status)?;
        bail!("runtime returned an unexpected status response");
    };
    if !should_upgrade_runtime(info) {
        return Ok(status);
    }
    let restart = transport::call(Request::ServerRestart { if_idle: true }, false);
    let restart = match restart {
        Err(error) if info.instance_id.is_empty() => {
            eprintln!("agent-bridge: legacy runtime did not accept idle restart: {error:#}");
            return Ok(status);
        }
        response => response?,
    };
    ensure_success(&restart)?;
    match restart.result {
        Some(ResponseResult::Accepted { accepted: false }) => {
            let refreshed = transport::call(Request::ServerStatus, true)?;
            if let Some(ResponseResult::ServerInfo(new_info)) = &refreshed.result
                && (new_info.stopping || new_info.instance_id != info.instance_id)
            {
                if new_info.stopping {
                    return transport::wait_for_restart(info);
                }
                return Ok(refreshed);
            }
            Ok(status)
        }
        Some(ResponseResult::Accepted { accepted: true }) => transport::wait_for_restart(info),
        _ => bail!("runtime returned an unexpected restart response"),
    }
}

fn create_session(request: Request) -> Result<ResponseEnvelope> {
    let status = start_runtime()?;
    require_launch_effort(&request, status.result.as_ref())?;
    transport::call(request, false)
}

fn require_launch_effort(request: &Request, result: Option<&ResponseResult>) -> Result<()> {
    if matches!(
        request,
        Request::Create {
            effort: Some(_),
            ..
        }
    ) && !matches!(result, Some(ResponseResult::ServerInfo(info)) if info.launch_effort)
    {
        bail!(
            "running agent-bridge Runtime does not support --effort; update or restart it and retry"
        );
    }
    Ok(())
}

fn terminal_session(options: TerminalOptions) -> Result<String> {
    if let Some(session) = options.session {
        let response = transport::call(
            Request::Show {
                session: session.clone(),
            },
            true,
        )?;
        ensure_success(&response)?;
        return Ok(session);
    }

    let worker = options
        .worker
        .context("missing required option: --worker")?;
    let cwd = match options.cwd {
        Some(cwd) => cwd,
        None => env::current_dir()
            .context("failed to determine the current working directory")?
            .to_string_lossy()
            .into_owned(),
    };
    let response = create_session(Request::Create {
        worker,
        cwd,
        pi_policy: None,
        prompt: options.prompt,
        model: options.model,
        effort: options.effort,
        owner: options.owner,
        always_approve: options.always_approve,
        sandbox: options.sandbox,
        dangerously_bypass: options.dangerously_bypass,
    })?;
    ensure_success(&response)?;
    match response.result {
        Some(ResponseResult::Session(state)) => Ok(state.session),
        _ => bail!("runtime returned an unexpected create response"),
    }
}

fn server_ui() -> Result<i32> {
    let response = transport::call(Request::ServerStatus, true)?;
    ensure_success(&response)?;
    match response.result {
        Some(ResponseResult::ServerInfo(info)) => match info.web_url {
            Some(url) => {
                open_browser(&url)?;
                eprintln!("agent-bridge WebUI: {url}");
                Ok(0)
            }
            None => bail!("runtime WebUI is unavailable; check server stderr"),
        },
        _ => bail!("runtime returned an unexpected server status response"),
    }
}

fn open_browser(url: &str) -> Result<()> {
    #[cfg(windows)]
    let mut command = Command::new("explorer.exe");
    #[cfg(target_os = "macos")]
    let mut command = Command::new("open");
    #[cfg(all(unix, not(target_os = "macos")))]
    let mut command = Command::new("xdg-open");
    #[cfg(not(any(windows, unix)))]
    bail!("opening a browser is unsupported on this platform; visit {url}");
    command
        .arg(url)
        .spawn()
        .context("failed to open the Runtime WebUI in the default browser")?;
    Ok(())
}

fn ensure_success(response: &ResponseEnvelope) -> Result<()> {
    if response.ok {
        return Ok(());
    }
    match &response.error {
        Some(error) => bail!("{}: {}", error.code, error.message),
        None => bail!("runtime returned an unsuccessful response without an error"),
    }
}

fn write_json(value: &impl Serialize) -> Result<()> {
    let stdout = io::stdout();
    let mut output = stdout.lock();
    serde_json::to_writer(&mut output, value).context("failed to write JSON response")?;
    output
        .write_all(b"\n")
        .context("failed to finish JSON response")
}

fn probe_worker(worker_kind: WorkerKind) -> Result<bool> {
    let bin = worker::resolve_worker_bin(worker_kind);
    let capabilities = worker::probe_worker_capabilities(worker_kind, &bin);
    if let Some(version) = capabilities.version.as_deref() {
        println!("[{}] {version}", worker_kind.as_str());
    } else if worker_kind == WorkerKind::Pi
        && capabilities.availability == worker::CapabilityStatus::NotInstalled
    {
        eprintln!("[pi] {}", worker::pi_missing_install_hint(&bin));
    }
    let available = capabilities.availability.is_available()
        && (!worker_kind.is_headless()
            || capabilities
                .headless
                .is_some_and(worker::CapabilityStatus::is_available));
    write_json(&serde_json::json!({
        "worker": worker_kind,
        "worker_capabilities": capabilities,
    }))?;
    Ok(available)
}

fn doctor(target: DoctorTarget) -> Result<i32> {
    let (ok, hooks_target) = match target {
        DoctorTarget::Grok => (probe_worker(WorkerKind::Grok)?, Some(HooksTarget::Grok)),
        DoctorTarget::Codex => (probe_worker(WorkerKind::Codex)?, Some(HooksTarget::Codex)),
        DoctorTarget::Pi => {
            println!("[pi] hooks: session-scoped `-e` extension (local Pi config untouched)");
            (probe_worker(WorkerKind::Pi)?, None)
        }
        DoctorTarget::Agy => (probe_worker(WorkerKind::Agy)?, None),
        DoctorTarget::OpenCode => (probe_worker(WorkerKind::OpenCode)?, None),
        DoctorTarget::Gemini => (probe_worker(WorkerKind::Gemini)?, None),
        DoctorTarget::CursorAgent => (probe_worker(WorkerKind::CursorAgent)?, None),
        DoctorTarget::Copilot => (probe_worker(WorkerKind::Copilot)?, None),
        DoctorTarget::All => {
            let grok_ok = probe_worker(WorkerKind::Grok)?;
            let codex_ok = probe_worker(WorkerKind::Codex)?;
            let pi_ok = probe_worker(WorkerKind::Pi)?;
            let agy_ok = probe_worker(WorkerKind::Agy)?;
            let opencode_ok = probe_worker(WorkerKind::OpenCode)?;
            let gemini_ok = probe_worker(WorkerKind::Gemini)?;
            let cursor_agent_ok = probe_worker(WorkerKind::CursorAgent)?;
            let copilot_ok = probe_worker(WorkerKind::Copilot)?;
            (
                grok_ok
                    || codex_ok
                    || pi_ok
                    || agy_ok
                    || opencode_ok
                    || gemini_ok
                    || cursor_agent_ok
                    || copilot_ok,
                Some(HooksTarget::All),
            )
        }
    };
    if let Some(hooks_target) = hooks_target
        && let Ok(hook_status) = hooks::status_target(hooks_target)
    {
        write_json(&hook_status)?;
    }
    match transport::call(Request::ServerStatus, false) {
        Ok(response) => write_json(&response)?,
        Err(_) => println!("runtime_server=stopped"),
    }
    if !ok {
        bail!("requested worker CLI was not available");
    }
    Ok(0)
}
