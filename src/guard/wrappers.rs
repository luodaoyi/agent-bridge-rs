pub(super) struct WrapperSpec {
    pub names: &'static [&'static str],
    pub value_flags: &'static [&'static str],
    pub command_flags: &'static [&'static str],
    pub positional_skips: usize,
    pub skip_unless: &'static [&'static str],
}

pub(super) const WRAPPER_SPECS: &[WrapperSpec] = &[
    WrapperSpec {
        names: &[
            "nohup", "command", "if", "then", "elif", "else", "fi", "do", "done", "while", "until",
            "setsid", "busybox",
        ],
        value_flags: &[],
        command_flags: &[],
        positional_skips: 0,
        skip_unless: &[],
    },
    WrapperSpec {
        names: &["exec"],
        value_flags: &["-a"],
        command_flags: &[],
        positional_skips: 0,
        skip_unless: &[],
    },
    WrapperSpec {
        names: &["sudo"],
        value_flags: &[
            "-u",
            "--user",
            "-g",
            "--group",
            "-C",
            "--close-from",
            "-p",
            "--prompt",
            "-r",
            "--role",
            "-t",
            "--type",
            "-U",
            "--other-user",
            "-a",
            "--auth",
            "-D",
            "--chdir",
            "-R",
            "--chroot",
            "-T",
            "--command-timeout",
            "-h",
            "--host",
        ],
        command_flags: &[],
        positional_skips: 0,
        skip_unless: &[],
    },
    WrapperSpec {
        names: &["doas"],
        value_flags: &["-u", "-C"],
        command_flags: &[],
        positional_skips: 0,
        skip_unless: &[],
    },
    WrapperSpec {
        names: &["pkexec"],
        value_flags: &["--user", "-u"],
        command_flags: &[],
        positional_skips: 0,
        skip_unless: &[],
    },
    WrapperSpec {
        names: &["su", "runuser"],
        value_flags: &[
            "-g",
            "--group",
            "-G",
            "--supp-group",
            "-s",
            "--shell",
            "-u",
            "--user",
            "-w",
            "--whitelist-environment",
        ],
        command_flags: &["-c", "--command"],
        positional_skips: 0,
        skip_unless: &[],
    },
    WrapperSpec {
        names: &["time"],
        value_flags: &["-f", "-o"],
        command_flags: &[],
        positional_skips: 0,
        skip_unless: &[],
    },
    WrapperSpec {
        names: &["nice"],
        value_flags: &["-n", "--adjustment"],
        command_flags: &[],
        positional_skips: 0,
        skip_unless: &[],
    },
    WrapperSpec {
        names: &["stdbuf"],
        value_flags: &["-i", "--input", "-o", "--output", "-e", "--error"],
        command_flags: &[],
        positional_skips: 0,
        skip_unless: &[],
    },
    WrapperSpec {
        names: &["ionice"],
        value_flags: &[
            "-c",
            "--class",
            "-n",
            "--classdata",
            "-p",
            "--pid",
            "-P",
            "--pgid",
            "-u",
            "--uid",
        ],
        command_flags: &[],
        positional_skips: 0,
        skip_unless: &[],
    },
    WrapperSpec {
        names: &["xargs"],
        value_flags: &["-I", "-L", "-n", "-P", "-d", "-a"],
        command_flags: &[],
        positional_skips: 0,
        skip_unless: &[],
    },
    WrapperSpec {
        names: &["strace"],
        value_flags: &["-e", "-o", "-p", "-s", "-u", "-E", "-P", "-S"],
        command_flags: &[],
        positional_skips: 0,
        skip_unless: &[],
    },
    WrapperSpec {
        names: &["timeout"],
        value_flags: &["-s", "--signal", "-k", "--kill-after"],
        command_flags: &[],
        positional_skips: 1,
        skip_unless: &[],
    },
    WrapperSpec {
        names: &["chroot"],
        value_flags: &["--userspec", "--groups"],
        command_flags: &[],
        positional_skips: 1,
        skip_unless: &[],
    },
    WrapperSpec {
        names: &["taskset"],
        value_flags: &["-c", "--cpu-list"],
        command_flags: &[],
        positional_skips: 1,
        skip_unless: &["-c", "--cpu-list"],
    },
    WrapperSpec {
        names: &["flock"],
        value_flags: &["-w", "--wait", "-E", "--conflict-exit-code"],
        command_flags: &["-c", "--command"],
        positional_skips: 1,
        skip_unless: &[],
    },
    WrapperSpec {
        names: &["script"],
        value_flags: &[
            "-t",
            "--timing",
            "-T",
            "--log-timing",
            "-B",
            "--log-io",
            "-I",
            "--log-in",
            "-O",
            "--log-out",
        ],
        command_flags: &["-c", "--command"],
        positional_skips: 0,
        skip_unless: &[],
    },
];

pub(super) const POSIX_SHELLS: &[&str] =
    &["sh", "bash", "zsh", "dash", "fish", "ksh", "csh", "tcsh"];
pub(super) const PACKAGE_RUNNERS: &[&str] = &["npx", "pnpx", "bunx"];
pub(super) const PACKAGE_MANAGERS: &[&str] = &["pnpm", "npm", "yarn"];
const BUILTIN_DISPATCH_CMDS: &[&str] = &[
    "eval",
    "env",
    "agent-bridge",
    "cmd",
    "powershell",
    "pwsh",
    "find",
];

pub(super) fn is_known_dispatch_cmd(cmd: &str) -> bool {
    find_wrapper_spec(cmd).is_some()
        || POSIX_SHELLS.contains(&cmd)
        || PACKAGE_RUNNERS.contains(&cmd)
        || PACKAGE_MANAGERS.contains(&cmd)
        || BUILTIN_DISPATCH_CMDS.contains(&cmd)
}

pub(super) fn find_wrapper_spec(cmd: &str) -> Option<&'static WrapperSpec> {
    WRAPPER_SPECS.iter().find(|spec| spec.names.contains(&cmd))
}

pub(super) fn skip_wrapper_flags(tokens: &[String], start: usize, value_flags: &[&str]) -> usize {
    skip_wrapper_flags_with_trace(tokens, start, value_flags, &[]).0
}

pub(super) fn skip_wrapper_flags_with_trace(
    tokens: &[String],
    mut index: usize,
    value_flags: &[&str],
    skip_unless: &[&str],
) -> (usize, bool) {
    let mut saw_unless = false;
    while index < tokens.len() {
        let arg = tokens[index].as_str();
        if arg == "--" {
            return (index + 1, saw_unless);
        }
        if skip_unless.iter().any(|flag| {
            arg == *flag
                || (flag.starts_with("--")
                    && arg.starts_with(flag)
                    && arg[flag.len()..].starts_with('='))
                || (flag.len() == 2 && arg.starts_with(flag))
        }) {
            saw_unless = true;
        }
        if !arg.starts_with('-') {
            break;
        }
        index += if value_flags.contains(&arg) { 2 } else { 1 };
    }
    (index, saw_unless)
}
