use std::ffi::{OsStr, OsString};

use crate::protocol::CodexSandboxMode;

/// Returns true when `codex --help` declares the `app-server` subcommand.
pub(crate) fn codex_help_declares_app_server(help: &str) -> bool {
    help.lines().any(|line| {
        let trimmed = line.trim_start();
        trimmed == "app-server"
            || trimmed
                .strip_prefix("app-server")
                .is_some_and(|rest| rest.starts_with(|c: char| c.is_ascii_whitespace()))
    })
}

/// Returns true when `codex app-server --help` declares `--listen` or `--stdio`.
pub(crate) fn codex_app_server_help_supported(help: &str) -> bool {
    super::launch_options::option_line(help, "--listen").is_some()
        || super::launch_options::option_line(help, "--stdio").is_some()
}

/// Builds `(program, args)` for a dedicated per-session `codex app-server --listen stdio://`.
/// Windows pnpm/npm `.cmd` shims are unwrapped directly to `node.exe <script.js>` or native `.exe`.
pub(crate) fn build_app_server_argv(
    bin: &OsStr,
    effort_config: Option<&str>,
) -> (OsString, Vec<OsString>) {
    let (program, mut args) = super::command::resolve_launch_target(bin);
    args.push(OsString::from("app-server"));
    args.push(OsString::from("--listen"));
    args.push(OsString::from("stdio://"));
    if let Some(native_effort) = effort_config {
        args.push(OsString::from("-c"));
        args.push(OsString::from(format!(
            "model_reasoning_effort=\"{native_effort}\""
        )));
    }
    (program, args)
}

pub(crate) fn approval_policy_for(
    always_approve: bool,
    dangerously_bypass: bool,
) -> Option<&'static str> {
    (dangerously_bypass || always_approve).then_some("never")
}

pub(crate) fn sandbox_mode_for(
    always_approve: bool,
    sandbox: Option<CodexSandboxMode>,
    dangerously_bypass: bool,
) -> Option<&'static str> {
    if dangerously_bypass {
        Some("danger-full-access")
    } else {
        sandbox
            .or_else(|| always_approve.then_some(CodexSandboxMode::WorkspaceWrite))
            .map(CodexSandboxMode::as_cli_arg)
    }
}
