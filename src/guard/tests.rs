use super::*;

fn agy_payload(command: &str) -> Vec<u8> {
    json!({
        "toolCall": {
            "name": "run_command",
            "args": { "CommandLine": command }
        }
    })
    .to_string()
    .into_bytes()
}

fn codex_payload(command: &str) -> Vec<u8> {
    json!({
        "hook_event_name": "PreToolUse",
        "tool_name": "Bash",
        "tool_input": { "command": command }
    })
    .to_string()
    .into_bytes()
}

#[test]
fn blocks_direct_codex_invocations_across_wrappers_and_paths() {
    let blocked = [
        "codex",
        "codex exec \"hello\"",
        "codex resume abc",
        "codex.exe --model gpt-5",
        r"C:\Users\me\AppData\Roaming\npm\codex.cmd exec fix",
        "/usr/local/bin/codex -q \"test\"",
        "echo ok && codex exec \"hi\"",
        "FOO=1; codex exec \"hi\"",
        "env FOO=bar codex exec \"hi\"",
        "cmd /c \"codex exec hi\"",
        "powershell -NoProfile -Command \"codex exec hi\"",
        "pwsh -c 'codex exec hi'",
        "bash -c \"codex exec hi\"",
        "npx @openai/codex exec hi",
        "npx @openai/codex@latest exec hi",
        "pnpm dlx @openai/codex exec hi",
        "pnpm --silent dlx @openai/codex exec hi",
        "npm exec codex -- exec hi",
        "npm --silent exec -- codex exec hi",
        "npx -c 'codex exec hi'",
        "npm exec -c 'codex exec hi'",
        "npx --call='codex exec hi'",
        "cat <(codex exec hi)",
        "tee >(codex exec hi)",
        "! codex exec hi",
        ">out codex exec hi",
        "> out codex exec hi",
        "2>&1 codex exec hi",
        "powershell -ec YwBvAGQAZQB4ACAAZQB4AGUAYwAgAGgAaQA=",
        "(codex exec hi)",
        "{ codex exec hi; }",
        "if true; then codex exec hi; fi",
        "sudo codex exec hi",
        "sudo -u root codex exec hi",
        "sudo --user root codex exec hi",
        "env --unset FOO codex exec hi",
        "env --chdir /tmp codex exec hi",
        "time -p codex exec hi",
        "timeout 5 codex exec hi",
        "timeout -s KILL 5 codex exec hi",
        "eval 'codex exec hi'",
        "env -S 'codex exec hi'",
        "env -S'codex exec hi'",
        "env --split-string 'codex exec hi'",
        "& \"C:\\tools\\codex.exe\" exec hi",
        "echo $(codex exec hi)",
        "echo \"it's $(codex exec hi)\"",
        "echo `codex exec hi`",
        "nohup -- codex exec hi",
        "command -- codex exec hi",
        "exec -- codex exec hi",
        r"co\dex exec hi",
        "/usr/bin/co\\dex exec hi",
        "eval eval eval eval eval eval eval eval codex exec hi",
    ];
    for cmd in blocked {
        assert!(
            matches!(
                evaluate_payload(GuardHost::Agy, &agy_payload(cmd)),
                GuardDecision::Deny(_)
            ),
            "AGY guard should deny: {cmd}"
        );
        assert!(
            matches!(
                evaluate_payload(GuardHost::Codex, &codex_payload(cmd)),
                GuardDecision::Deny(_)
            ),
            "Codex guard should deny: {cmd}"
        );
    }
}

#[test]
fn allows_agent_bridge_codex_version_and_non_command_mentions() {
    let allowed = [
        "agent-bridge create --worker codex --cwd . --prompt \"run codex exec\"",
        r"C:\Users\me\.agent-bridge\bin\agent-bridge.exe send --session s1 --text codex",
        "codex --version",
        "codex -V",
        "/usr/local/bin/codex --version",
        "git status && cargo test",
        "echo \"do not run codex directly\"",
        "rg codex src/",
    ];
    for cmd in allowed {
        assert_eq!(
            evaluate_payload(GuardHost::Agy, &agy_payload(cmd)),
            GuardDecision::Allow,
            "AGY guard should allow: {cmd}"
        );
        assert_eq!(
            evaluate_payload(GuardHost::Codex, &codex_payload(cmd)),
            GuardDecision::Allow,
            "Codex guard should allow: {cmd}"
        );
    }
}

#[test]
fn ignores_non_command_tools_and_malformed_or_empty_stdin() {
    assert_eq!(evaluate_payload(GuardHost::Agy, b""), GuardDecision::Allow);
    assert_eq!(
        evaluate_payload(GuardHost::Codex, b"{not json"),
        GuardDecision::Allow
    );
    assert_eq!(
        evaluate_payload(
            GuardHost::Agy,
            br#"{"toolCall":{"name":"read_file","args":{"Path":"codex"}}}"#
        ),
        GuardDecision::Allow
    );
    assert_eq!(
        evaluate_payload(
            GuardHost::Codex,
            br#"{"hook_event_name":"PreToolUse","tool_name":"Read","tool_input":{"file_path":"/tmp/codex"}}"#
        ),
        GuardDecision::Allow
    );
}

#[test]
fn dry_run_checks_pass_for_both_hosts() {
    assert!(dry_run_check(GuardHost::Agy));
    assert!(dry_run_check(GuardHost::Codex));
}

#[test]
fn read_bounded_stdin_flags_oversized_payloads_for_deny() {
    let exact = vec![b'a'; MAX_STDIN_BYTES];
    let (buf, truncated) = read_bounded_stdin(exact.as_slice());
    assert!(!truncated);
    assert_eq!(buf.len(), MAX_STDIN_BYTES);

    let over = vec![b'a'; MAX_STDIN_BYTES + 10];
    let (buf, truncated) = read_bounded_stdin(over.as_slice());
    assert!(truncated);
    assert_eq!(buf.len(), MAX_STDIN_BYTES);
}

#[test]
fn denies_attached_shell_payloads_and_escaped_wrappers() {
    for cmd in [
        "bash -c'codex exec hi'",
        "sh -c\"codex exec hi\"",
        "bash -ce 'codex exec hi'",
        "pwsh -Command\"codex exec hi\"",
        "pwsh -ecYwBvAGQAZQB4ACAAZQB4AGUAYwAgAGgAaQA=",
        "cmd /c\"codex exec hi\"",
        "s\\udo codex exec hi",
        "ev\\al 'codex exec hi'",
        "npx -c'codex exec hi'",
        "npm exec -c'codex exec hi'",
        "nice codex exec hi",
        "nice -n 10 codex exec hi",
        "setsid codex exec hi",
        "stdbuf -o0 codex exec hi",
        "ionice -c 2 codex exec hi",
        "chroot /mnt codex exec hi",
        "taskset 0x1 codex exec hi",
        "taskset -c 0 codex exec hi",
        "flock /tmp/l codex exec hi",
        "flock /tmp/l -c 'codex exec hi'",
        "strace -f codex exec hi",
        "su -c 'codex exec hi'",
        "su root -c 'codex exec hi'",
        "doas codex exec hi",
        "pkexec codex exec hi",
        "script -c 'codex exec hi' /dev/null",
        "fish -c 'codex exec hi'",
        "busybox sh -c 'codex exec hi'",
        "bash -c $'codex exec hi'",
        "$'\\x63odex' exec hi",
        "pnpm exec codex exec hi",
        "pnpm --filter app exec codex exec hi",
        "pnpm -F app exec codex exec hi",
        "npm -w app exec codex exec hi",
        "npm --workspace app exec codex exec hi",
        "yarn --cwd /tmp exec codex exec hi",
        "yarn dlx codex exec hi",
        "yarn exec codex exec hi",
        "find . -exec codex exec hi +",
        "find . -name '*.txt' -exec echo {} \\; -execdir codex exec hi \\;",
        "echo $(echo ')' ; codex exec hi)",
        "echo 'codex exec hi' | bash",
        "bash <<< 'codex exec hi'",
        "bash <(echo codex)",
        "bash -Onocaseglob -c 'codex exec hi'",
        "exec -a foo codex exec hi",
        "flock /tmp/l -x codex exec hi",
        "$\"codex\" exec hi",
        "codex>/dev/null",
        "codex>out exec hi",
        "codex</in",
        "f() { codex exec hi; }; f",
        "f () { codex exec hi; }; f",
        "function f { codex exec hi; }; f",
    ] {
        assert!(
            matches!(analyze_command(cmd, 0), GuardDecision::Deny(_)),
            "expected deny for {cmd}"
        );
    }
    assert_eq!(
        analyze_command("$(which git) status", 0),
        GuardDecision::Allow
    );
    assert_eq!(
        analyze_command("bash -ce 'echo hi'", 0),
        GuardDecision::Allow
    );
}

#[test]
fn read_bounded_stdin_fails_closed_on_read_error_and_retries_interrupted() {
    struct FailReader;
    impl std::io::Read for FailReader {
        fn read(&mut self, _buf: &mut [u8]) -> std::io::Result<usize> {
            Err(std::io::Error::other("boom"))
        }
    }
    let (_, truncated) = read_bounded_stdin(FailReader);
    assert!(truncated);

    struct InterruptOnceReader {
        interrupted: bool,
        done: bool,
    }
    impl std::io::Read for InterruptOnceReader {
        fn read(&mut self, buf: &mut [u8]) -> std::io::Result<usize> {
            if !self.interrupted {
                self.interrupted = true;
                return Err(std::io::Error::from(std::io::ErrorKind::Interrupted));
            }
            if !self.done {
                self.done = true;
                buf[..2].copy_from_slice(b"{}");
                return Ok(2);
            }
            Ok(0)
        }
    }
    let (buf, truncated) = read_bounded_stdin(InterruptOnceReader {
        interrupted: false,
        done: false,
    });
    assert!(!truncated);
    assert_eq!(buf, b"{}");
}
