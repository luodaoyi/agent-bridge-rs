use super::command::PARENT_HOST_ENV_KEYS;
use super::*;
use std::{ffi::OsString, fs, path::Path};

use crate::protocol::{CodexSandboxMode, SessionPhase, WorkerKind};

#[test]
fn dsh_admission_selection_and_protocol_contract() {
    use crate::protocol::{ClientKind, LaunchEffort};
    let worker: WorkerKind = "dsh".parse().unwrap();
    assert_eq!(worker, WorkerKind::Dsh);
    assert_eq!(worker.as_str(), "dsh");
    assert_eq!(worker.headless_result_source(), Some("dsh_headless_jsonl"));
    assert_eq!(serde_json::to_string(&worker).unwrap(), "\"dsh\"");
    assert_eq!(
        serde_json::from_str::<WorkerKind>("\"dsh\"").unwrap(),
        worker
    );
    for host in [Some(ClientKind::Agy), Some(ClientKind::Codex)] {
        validate_host_worker(host, worker).unwrap();
    }
    for host in [None, Some(ClientKind::Unknown)] {
        assert!(validate_host_worker(host, worker).is_err());
    }
    assert!(validate_host_worker(Some(ClientKind::Agy), WorkerKind::OpenCode).is_err());
    assert!(validate_host_worker(Some(ClientKind::Agy), WorkerKind::Agy).is_err());
    validate_headless_create(worker, Some("PONG"), false).unwrap();
    for prompt in [None, Some(""), Some(" \n")] {
        assert!(validate_headless_create(worker, prompt, false).is_err());
    }
    assert!(validate_headless_create(worker, Some("PONG"), true).is_err());
    dsh::validate_selection(None, false).unwrap();
    assert!(dsh::validate_selection(Some(""), false).is_err());
    assert!(dsh::validate_selection(None, true).is_err());
    let absent = std::ffi::OsStr::new("must-not-probe-dsh");
    assert!(plan_worker_launch(worker, absent, Some("model".into()), None, false).is_err());
    assert!(plan_worker_launch(worker, absent, None, Some(LaunchEffort::Low), false).is_err());
    assert_eq!(dsh::launch_args(), ["--profile", "headless", "--json", "-"]);
}

#[test]
fn restricted_pi_launch_disables_discovery_and_preserves_policy_as_one_argument() {
    let mut command = build_worker_command(
        WorkerKind::Pi,
        &OsString::from("pi"),
        Path::new("."),
        None,
        Some("provider/model:low"),
        false,
        None,
        false,
        "session",
        None,
    )
    .unwrap();
    let policy = Path::new("controller files/policy.json");
    let extension = Path::new("runtime files/role-policy.mjs");
    super::command::append_pi_policy_args(&mut command, policy, extension);
    let args = command.get_argv();
    let tail: Vec<_> = args
        .iter()
        .rev()
        .take(4)
        .rev()
        .map(|arg| arg.to_string_lossy().into_owned())
        .collect();
    assert_eq!(
        tail,
        [
            "-e",
            "runtime files/role-policy.mjs",
            "--audit-policy",
            "controller files/policy.json"
        ]
    );
    for flag in [
        "--no-builtin-tools",
        "--no-extensions",
        "--no-mcp",
        "--no-skills",
        "--no-context-files",
        "--no-approve",
    ] {
        assert!(args.iter().any(|arg| arg == flag));
    }
    assert!(!args.iter().any(|arg| arg == "--no-tools"));
}

#[test]
fn builds_codex_command_with_default_workspace_write_approval_and_strips_parent_env() {
    let cwd = Path::new(r"C:\repo\.worktrees\task\core");
    let command = build_worker_command(
        WorkerKind::Codex,
        &OsString::from("codex.exe"),
        cwd,
        Some("implement feature"),
        Some("gpt-5-codex"),
        true,
        None,
        false,
        "01234567-89ab-4def-8123-456789abcdef",
        None,
    )
    .unwrap();
    let argv = command
        .get_argv()
        .iter()
        .map(|item| item.to_string_lossy().into_owned())
        .collect::<Vec<_>>();
    assert_eq!(
        argv,
        vec![
            "codex.exe",
            "-C",
            r"C:\repo\.worktrees\task\core",
            "-m",
            "gpt-5-codex",
            "-s",
            "workspace-write",
            "-a",
            "never",
            "implement feature",
        ]
    );
    assert_eq!(
        command
            .get_env("AGENT_BRIDGE_SESSION_ID")
            .map(|v| v.to_string_lossy().into_owned()),
        Some("01234567-89ab-4def-8123-456789abcdef".to_owned())
    );
    assert_eq!(
        command
            .get_env("AGENT_BRIDGE_WORKER")
            .map(|v| v.to_string_lossy().into_owned()),
        Some("codex".to_owned())
    );
    for stripped in PARENT_HOST_ENV_KEYS {
        assert_eq!(command.get_env(stripped), None);
    }
}

#[test]
fn builds_codex_command_with_dangerously_bypass() {
    let command = build_worker_command(
        WorkerKind::Codex,
        &OsString::from("codex"),
        Path::new("/tmp/repo"),
        None,
        None,
        true,
        Some(CodexSandboxMode::ReadOnly),
        true,
        "01234567-89ab-4def-8123-456789abcdef",
        None,
    )
    .unwrap();
    let argv = command
        .get_argv()
        .iter()
        .map(|item| item.to_string_lossy().into_owned())
        .collect::<Vec<_>>();
    assert_eq!(
        argv,
        vec![
            "codex",
            "-C",
            "/tmp/repo",
            "--dangerously-bypass-approvals-and-sandbox"
        ]
    );
}

#[test]
fn parses_windows_native_exe_shims() {
    let dir = Path::new("bin");
    let pnpm = concat!(
        "@SETLOCAL\r\n",
        r#"@"%~dp0\..\global\v11\c9dc-1a2a170935e-f68dbf1ac82de6a1\node_modules\opencode-ai\bin\opencode.exe"   %*"#,
        "\r\n"
    );
    let npm = "\"%dp0%\\node_modules\\opencode-ai\\bin\\opencode.exe\"   %*\r\n";
    for (shim, relative) in [
        (
            pnpm,
            "../global/v11/c9dc-1a2a170935e-f68dbf1ac82de6a1/node_modules/opencode-ai/bin/opencode.exe",
        ),
        (npm, "node_modules/opencode-ai/bin/opencode.exe"),
        (
            r#"  @ "%dp0%/NODE_MODULES/my package/tool.EXE" %*"#,
            "NODE_MODULES/my package/tool.EXE",
        ),
    ] {
        let mut expected = dir.to_path_buf();
        expected.extend(relative.split('/'));
        assert_eq!(
            parse_windows_node_cmd_shim(dir, shim),
            Some((expected.into_os_string(), Vec::new())),
            "{shim}"
        );
    }
}

#[test]
fn rejects_invalid_windows_native_exe_shims() {
    for shim in [
        r#""%~dp0\node_modules\tool.exe" --extra %*"#,
        r#""%~dp0\node_modules\tool.exe" %* && echo done"#,
        r#""C:\node_modules\tool.exe" %*"#,
        r#""%dp0%\my_node_modules\tool.exe" %*"#,
        r#""%dp0%\node_modules\pkg\..\tool.exe" %*"#,
        r#""%dp0%/node_modules/../node_modules/tool.exe" %*"#,
        r#""%dp0%\node_modules\tool.cmd" %*"#,
    ] {
        assert_eq!(
            parse_windows_node_cmd_shim(Path::new("bin"), shim),
            None,
            "{shim}"
        );
    }
}

#[cfg(windows)]
#[test]
fn opencode_runs_windows_native_exe_shim() {
    let dir = tempfile::tempdir().unwrap();
    let bin = dir.path().join("bin");
    let target = dir
        .path()
        .join("global/v11/pkg/node_modules/opencode-ai/bin");
    fs::create_dir_all(&bin).unwrap();
    fs::create_dir_all(&target).unwrap();
    fs::copy(
        std::env::current_exe().unwrap(),
        target.join("opencode.exe"),
    )
    .unwrap();
    let cmd_path = bin.join("opencode.cmd");
    fs::write(
        &cmd_path,
        concat!(
            "@SETLOCAL\r\n",
            r#"@"%~dp0\..\global\v11\pkg\node_modules\opencode-ai\bin\opencode.exe"   %*"#,
            "\r\n"
        ),
    )
    .unwrap();

    let output = crate::worker::opencode::build_command(cmd_path.as_os_str())
        .unwrap()
        .arg("--help")
        .output()
        .unwrap();
    assert!(output.status.success(), "{output:?}");
    assert!(!output.stdout.is_empty());
}

#[test]
fn parses_pnpm_and_npm_windows_cmd_node_shims() {
    let dir = tempfile::tempdir().unwrap();
    let shim_content = r#"@SETLOCAL
@IF EXIST "%~dp0\node.exe" (
  "%~dp0\node.exe"  "%~dp0\..\global\v11\pkg\node_modules\@openai\codex\bin\codex.js" %*
) ELSE (
  @SET PATHEXT=%PATHEXT:;.JS;=;%
  node  "%~dp0\..\global\v11\pkg\node_modules\@openai\codex\bin\codex.js" %*
)
"#;
    let (node_bin, args) = parse_windows_node_cmd_shim(dir.path(), shim_content).unwrap();
    assert_eq!(node_bin, OsString::from("node.exe"));
    assert_eq!(
        args,
        vec![
            dir.path()
                .join("..")
                .join("global")
                .join("v11")
                .join("pkg")
                .join("node_modules")
                .join("@openai")
                .join("codex")
                .join("bin")
                .join("codex.js")
                .into_os_string()
        ]
    );

    let local_node = dir.path().join("node.exe");
    fs::write(&local_node, b"").unwrap();
    let npm_shim = "\"%_prog%\"  \"%dp0%\\node_modules\\@openai\\codex\\bin\\codex.js\" %*\n";
    let (local_node_bin, npm_args) = parse_windows_node_cmd_shim(dir.path(), npm_shim).unwrap();
    assert_eq!(local_node_bin, local_node.into_os_string());
    assert_eq!(
        npm_args,
        vec![
            dir.path()
                .join("node_modules")
                .join("@openai")
                .join("codex")
                .join("bin")
                .join("codex.js")
                .into_os_string()
        ]
    );
}

#[test]
fn build_worker_command_unwraps_cmd_shim_on_disk() {
    let dir = tempfile::tempdir().unwrap();
    let cmd_path = dir.path().join("codex.CMD");
    fs::write(
        &cmd_path,
        "node \"%~dp0\\node_modules\\@openai\\codex\\bin\\codex.js\" %*\n",
    )
    .unwrap();

    let command = build_worker_command(
        WorkerKind::Codex,
        &cmd_path.clone().into_os_string(),
        dir.path(),
        Some("hello <world> & test"),
        None,
        true,
        None,
        false,
        "01234567-89ab-4def-8123-456789abcdef",
        None,
    )
    .unwrap();
    let argv = command
        .get_argv()
        .iter()
        .map(|item| item.to_string_lossy().into_owned())
        .collect::<Vec<_>>();
    assert_eq!(argv[0], "node.exe");
    assert!(argv[1].ends_with("codex.js"), "argv[1]={}", argv[1]);
    assert_eq!(
        &argv[2..],
        &[
            "-C",
            &dir.path().to_string_lossy(),
            "-s",
            "workspace-write",
            "-a",
            "never",
            "hello <world> & test"
        ]
    );
}

#[test]
fn detects_codex_0172_folder_access_trust_prompt() {
    let screen = "\n  Folder access\n  D:\\sources\\repos-new\\gh\\agent-bridge-rs\\.worktrees\\refactor-session-split\n\n  Trust this folder? Codex can read, edit, and run files here, subject to your permission settings.\n\n› 1. Trust and continue\n  2. Back to Agent Command Center\n\n  enter continue · esc back\n";
    assert_eq!(
        blocked_reason(WorkerKind::Codex, screen),
        Some("codex-trust-directory")
    );
}

#[test]
fn detects_codex_0172_hook_review_prompt_and_ready_or_spinner_titles() {
    let hook_screen = "\n  Hooks need review\n\n  1. Review hooks\n› 2. Trust all and continue\n";
    assert_eq!(
        blocked_reason(WorkerKind::Codex, hook_screen),
        Some("codex-hook-trust")
    );
    assert_eq!(
        phase_from_title(WorkerKind::Codex, Some("Ready | Modularize Rust transport")),
        Some(SessionPhase::Idle)
    );
    assert_eq!(
        phase_from_title(WorkerKind::Codex, Some("Ready")),
        Some(SessionPhase::Idle)
    );
    assert_eq!(
        phase_from_title(WorkerKind::Codex, Some("⠋ Thinking...")),
        Some(SessionPhase::Running)
    );
}

#[test]
fn builds_pi_command_with_session_extension_and_no_local_state_dir() {
    assert!(worker_state_dir(WorkerKind::Pi, Path::new("/tmp/repo")).is_none());
    assert!(
        pi_missing_install_hint(std::ffi::OsStr::new("pi")).contains("install Pi Agent locally")
    );
    assert!(!worker_bin_exists_for_launch(std::ffi::OsStr::new(
        "/nonexistent/path/to/pi-cli-xyz"
    )));

    let ext_path = Path::new("/tmp/private/agent-bridge-pi.mjs");
    let pi_cmd = build_worker_command_with_options(
        WorkerKind::Pi,
        &OsString::from("pi"),
        Path::new("/tmp/repo"),
        Some("say hi"),
        Some("openai/gpt-5:high"),
        true,
        None,
        false,
        "01234567-89ab-4def-8123-456789abcdef",
        Some(ext_path),
        false,
    )
    .unwrap();
    let pi_argv = pi_cmd
        .get_argv()
        .iter()
        .map(|item| item.to_string_lossy().into_owned())
        .collect::<Vec<_>>();
    assert_eq!(pi_argv[0], "pi");
    assert!(pi_argv.windows(2).any(|pair| {
        pair[0] == "--session-id" && pair[1] == "01234567-89ab-4def-8123-456789abcdef"
    }));
    assert!(
        pi_argv
            .windows(2)
            .any(|pair| { pair[0] == "-e" && pair[1] == ext_path.to_string_lossy() })
    );
    assert!(pi_argv.contains(&"--approve".to_owned()));
    assert!(
        pi_argv
            .windows(2)
            .any(|pair| pair[0] == "--model" && pair[1] == "openai/gpt-5:high")
    );
    assert_eq!(pi_argv.last().map(String::as_str), Some("say hi"));
    assert_eq!(phase_from_title(WorkerKind::Pi, Some("pi")), None);
    assert_eq!(
        phase_from_title(WorkerKind::Pi, Some("⠋ pi")),
        Some(SessionPhase::Running)
    );

    let temp_root = std::env::temp_dir().join(format!("ab-pi-ext-test-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&temp_root);
    let written = ensure_pi_bridge_extension_in(&temp_root).unwrap();
    assert!(written.is_file());
    let again = ensure_pi_bridge_extension_in(&temp_root).unwrap();
    assert_eq!(written, again);
    let blocked_dir = temp_root.join("blocked-file");
    std::fs::write(&blocked_dir, b"not-a-dir").unwrap();
    assert!(ensure_pi_bridge_extension_in(&blocked_dir).is_err());
    let _ = std::fs::remove_dir_all(&temp_root);
}

#[test]
fn parses_dsh_desktop_windows_cmd_shim() {
    let dir = Path::new("bin");
    let shim = concat!(
        "@echo off\r\n",
        "setlocal DisableDelayedExpansion\r\n",
        "set \"ELECTRON_RUN_AS_NODE=1\"\r\n",
        "\"%~dp0..\\..\\..\\..\\DeepSeek Harness.exe\" --expose-internals \"%~dp0..\\..\\..\\app.asar\\dsh\\node_modules\\@deepseek-ai\\dsh-desktop-host\\lib\\cli.js\" %*\r\n",
        "exit /b %errorlevel%\r\n"
    );
    let (exe, args) = dsh::parse_dsh_desktop_cmd_shim(dir, shim).unwrap();
    let mut expected_exe = dir.to_path_buf();
    expected_exe.extend(["..", "..", "..", "..", "DeepSeek Harness.exe"]);
    let mut expected_cli = dir.to_path_buf();
    expected_cli.extend([
        "..",
        "..",
        "..",
        "app.asar",
        "dsh",
        "node_modules",
        "@deepseek-ai",
        "dsh-desktop-host",
        "lib",
        "cli.js",
    ]);
    assert_eq!(exe, expected_exe.into_os_string());
    assert_eq!(
        args,
        vec![
            OsString::from("--expose-internals"),
            expected_cli.into_os_string()
        ]
    );
    assert_eq!(
        dsh::parse_dsh_desktop_cmd_shim(dir, &shim.replace("ELECTRON_RUN_AS_NODE=1", "FOO=1")),
        None
    );
    assert_eq!(
        dsh::parse_dsh_desktop_cmd_shim(dir, &shim.replace(" %*\r\n", " --extra %*\r\n")),
        None
    );
}

#[test]
fn core_worker_host_admission_matrix() {
    use crate::protocol::ClientKind;

    let mut approved = 0;
    for host in [
        Some(ClientKind::Codex),
        Some(ClientKind::Agy),
        Some(ClientKind::Unknown),
        None,
    ] {
        for worker in [
            WorkerKind::Codex,
            WorkerKind::Pi,
            WorkerKind::Agy,
            WorkerKind::OpenCode,
            WorkerKind::Dsh,
        ] {
            let expected = match worker {
                WorkerKind::Agy | WorkerKind::OpenCode => host == Some(ClientKind::Codex),
                WorkerKind::Codex => host != Some(ClientKind::Codex),
                WorkerKind::Pi => true,
                WorkerKind::Dsh => matches!(host, Some(ClientKind::Agy | ClientKind::Codex)),
            };
            assert_eq!(validate_host_worker(host, worker).is_ok(), expected);
            if matches!(host, Some(ClientKind::Agy | ClientKind::Codex)) && expected {
                approved += 1;
            }
        }
    }
    assert_eq!(approved, 7);
    assert!(worker_state_dir(WorkerKind::Agy, Path::new(".")).is_none());
    assert_eq!(blocked_reason(WorkerKind::Agy, "Approve command"), None);
}

#[cfg(unix)]
#[test]
fn agy_launch_probes_only_capabilities_and_passes_exact_native_prompt_and_options() {
    use std::os::unix::fs::PermissionsExt;

    use crate::protocol::LaunchEffort;

    let dir = tempfile::tempdir().unwrap();
    let cli = dir.path().join("agy");
    fs::write(
        &cli,
        r#"#!/bin/sh
case "$1" in
--version) printf 'agy 1.4.4\n' ;;
--help) printf '%s\n' '  -p, --print <prompt>' '  --output-format <mode> (text, json, stream-json)' '  --disable-slash-commands' '  --no-server' '  --settings <json>' '  --model <name>' '  --effort <level> (none|low|medium|high|xhigh|max)' ;;
*) exit 23 ;;
esac
"#,
    )
    .unwrap();
    fs::set_permissions(&cli, fs::Permissions::from_mode(0o700)).unwrap();
    let launch = plan_worker_launch(
        WorkerKind::Agy,
        cli.as_os_str(),
        Some("native/model 中文".into()),
        Some(LaunchEffort::High),
        false,
    )
    .unwrap();
    assert_eq!(launch.receipt.applied.effort.as_deref(), Some("high"));
    assert_eq!(launch.receipt.effective.model, None);
    let prompt = "/literal & 中文\nsecond line";
    assert_eq!(
        agy_launch_args(prompt, &launch),
        [
            "--model",
            "native/model 中文",
            "--effort",
            "high",
            "--output-format",
            "json",
            "--disable-slash-commands",
            "--no-server",
            "--settings",
            r#"{"agentMode":""}"#,
            "--print",
            prompt,
        ]
        .map(OsString::from)
    );
    assert!(
        plan_worker_launch(
            WorkerKind::Agy,
            cli.as_os_str(),
            None,
            Some(LaunchEffort::Minimal),
            false,
        )
        .is_err()
    );
    let off = plan_worker_launch(
        WorkerKind::Agy,
        cli.as_os_str(),
        None,
        Some(LaunchEffort::Off),
        false,
    )
    .unwrap();
    assert_eq!(off.receipt.applied.effort.as_deref(), Some("none"));

    fs::write(&cli, "#!/bin/sh\nprintf 'agy 1.4.4\\n'\n").unwrap();
    assert!(plan_worker_launch(WorkerKind::Agy, cli.as_os_str(), None, None, false).is_err());
}

#[cfg(windows)]
#[test]
fn agy_rejects_unrecognized_cmd_shim_instead_of_cmd_exe() {
    let dir = tempfile::tempdir().unwrap();
    let bad = dir.path().join("agy.cmd");
    fs::write(&bad, "@echo off\r\ncalc.exe %*\r\n").unwrap();
    assert!(build_agy_command(bad.as_os_str()).is_err());

    let exe = dir.path().join("agy.exe");
    fs::write(&exe, b"").unwrap();
    let ok_exe = build_agy_command(exe.as_os_str()).unwrap();
    assert_eq!(ok_exe.get_program(), exe.as_os_str());

    let good = dir.path().join("agy-shim.cmd");
    fs::write(
        &good,
        "@echo off\r\n\"node.exe\" \"%~dp0\\node_modules\\agy\\bin\\agy.js\" %*\r\n",
    )
    .unwrap();
    let ok_shim = build_agy_command(good.as_os_str()).unwrap();
    assert_eq!(ok_shim.get_program(), OsString::from("node.exe"));
}

#[test]
fn codex_app_server_help_detection_and_policy_mapping() {
    use super::codex_app_server::*;

    let modern_help = "Usage: codex [OPTIONS]\n\nCommands:\n  exec              Run Codex\n  app-server        [experimental] Run the app server\n  help              Print help\n";
    assert!(codex_help_declares_app_server(modern_help));
    assert!(!codex_help_declares_app_server(
        "  --model <MODEL>\n  -c, --config <key=value>\n"
    ));
    assert!(!codex_help_declares_app_server(
        "  app-server-legacy  nope\n"
    ));

    assert!(codex_app_server_help_supported(
        "Options:\n      --listen <URL>\n      --stdio\n"
    ));
    assert!(codex_app_server_help_supported("  --listen <URL>\n"));
    assert!(codex_app_server_help_supported("  --stdio\n"));
    assert!(!codex_app_server_help_supported("Options:\n  -h, --help\n"));

    assert_eq!(approval_policy_for(false, false), None);
    assert_eq!(approval_policy_for(true, false), Some("never"));
    assert_eq!(approval_policy_for(false, true), Some("never"));
    assert_eq!(approval_policy_for(true, true), Some("never"));

    assert_eq!(sandbox_mode_for(false, None, false), None);
    assert_eq!(sandbox_mode_for(true, None, false), Some("workspace-write"));
    assert_eq!(
        sandbox_mode_for(true, Some(CodexSandboxMode::ReadOnly), false),
        Some("read-only")
    );
    assert_eq!(
        sandbox_mode_for(true, Some(CodexSandboxMode::ReadOnly), true),
        Some("danger-full-access")
    );
}

#[cfg(windows)]
#[test]
fn codex_app_server_argv_unwraps_windows_cmd_shim() {
    let dir = tempfile::tempdir().unwrap();
    let bin_dir = dir.path().join("bin");
    let pkg_dir = dir.path().join("node_modules/@openai/codex/bin");
    fs::create_dir_all(&bin_dir).unwrap();
    fs::create_dir_all(&pkg_dir).unwrap();
    fs::write(pkg_dir.join("codex.js"), "").unwrap();
    let shim = bin_dir.join("codex.cmd");
    fs::write(
        &shim,
        "@echo off\r\n\"node.exe\" \"%~dp0\\..\\node_modules\\@openai\\codex\\bin\\codex.js\" %*\r\n",
    )
    .unwrap();
    let (program, args) =
        super::codex_app_server::build_app_server_argv(shim.as_os_str(), Some("high"));
    assert_eq!(program, OsString::from("node.exe"));
    let strings: Vec<String> = args
        .iter()
        .map(|arg| arg.to_string_lossy().into_owned())
        .collect();
    assert!(strings[0].ends_with("codex.js"));
    assert_eq!(
        &strings[1..],
        [
            "app-server",
            "--listen",
            "stdio://",
            "-c",
            "model_reasoning_effort=\"high\""
        ]
    );
}
