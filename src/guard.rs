use std::{
    io::{self, Read},
    str::FromStr,
};

use anyhow::{Result, bail};
use base64::{Engine as _, engine::general_purpose::STANDARD as BASE64};
use serde_json::{Value, json};

mod parse;
#[cfg(test)]
mod tests;

use parse::{
    command_basename_lower, extract_command_substitutions, extract_posix_dash_c_attached,
    extract_ps_encoded_attached, is_env_assignment, redirection_skip_count, resolved_command_name,
    split_segments, strip_prefix_ignore_ascii_case, tokenize_segment,
    unescaped_command_basename_lower,
};

const MAX_STDIN_BYTES: usize = 256 * 1024;
const MAX_ANALYZE_DEPTH: usize = 8;

const DENY_REASON: &str = "Direct 'codex' CLI invocation is blocked by agent-bridge guard. Use `agent-bridge create --worker codex --cwd <path> --prompt <text>` instead.";

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub(crate) enum GuardHost {
    Agy,
    Codex,
}

impl GuardHost {
    pub(crate) const fn as_str(self) -> &'static str {
        match self {
            Self::Agy => "agy",
            Self::Codex => "codex",
        }
    }
}

impl FromStr for GuardHost {
    type Err = anyhow::Error;

    fn from_str(value: &str) -> Result<Self> {
        match value.trim().to_ascii_lowercase().as_str() {
            "agy" | "antigravity" => Ok(Self::Agy),
            "codex" => Ok(Self::Codex),
            other => bail!("unsupported guard host: {other}; expected 'agy' or 'codex'"),
        }
    }
}

#[derive(Clone, Debug, Eq, PartialEq)]
pub(crate) enum GuardDecision {
    Allow,
    Deny(String),
}

pub(crate) fn run_guard(host: GuardHost) -> Result<i32> {
    let (bytes, truncated) = read_bounded_stdin(io::stdin().lock());
    let decision = if truncated {
        GuardDecision::Deny(DENY_REASON.to_owned())
    } else {
        evaluate_payload(host, &bytes)
    };
    match (host, decision) {
        (GuardHost::Agy, GuardDecision::Allow) => {
            println!("{}", json!({ "decision": "allow" }));
        }
        (GuardHost::Agy, GuardDecision::Deny(reason)) => {
            println!("{}", json!({ "decision": "deny", "reason": reason }));
        }
        (GuardHost::Codex, GuardDecision::Allow) => {}
        (GuardHost::Codex, GuardDecision::Deny(reason)) => {
            println!(
                "{}",
                json!({
                    "hookSpecificOutput": {
                        "hookEventName": "PreToolUse",
                        "permissionDecision": "deny",
                        "permissionDecisionReason": reason,
                    }
                })
            );
        }
    }
    Ok(0)
}

pub(crate) fn dry_run_check(host: GuardHost) -> bool {
    let (deny_payload, allow_payload, version_payload) = match host {
        GuardHost::Agy => (
            br#"{"toolCall":{"name":"run_command","args":{"CommandLine":"codex exec \"hi\""}}}"#
                .as_slice(),
            br#"{"toolCall":{"name":"run_command","args":{"CommandLine":"agent-bridge create --worker codex --cwd . --prompt \"hi\""}}}"#
                .as_slice(),
            br#"{"toolCall":{"name":"run_command","args":{"CommandLine":"codex --version"}}}"#
                .as_slice(),
        ),
        GuardHost::Codex => (
            br#"{"hook_event_name":"PreToolUse","tool_name":"Bash","tool_input":{"command":"codex exec \"hi\""}}"#
                .as_slice(),
            br#"{"hook_event_name":"PreToolUse","tool_name":"Bash","tool_input":{"command":"agent-bridge create --worker codex --cwd . --prompt \"hi\""}}"#
                .as_slice(),
            br#"{"hook_event_name":"PreToolUse","tool_name":"Bash","tool_input":{"command":"codex --version"}}"#
                .as_slice(),
        ),
    };
    matches!(evaluate_payload(host, deny_payload), GuardDecision::Deny(_))
        && evaluate_payload(host, allow_payload) == GuardDecision::Allow
        && evaluate_payload(host, version_payload) == GuardDecision::Allow
}

fn read_bounded_stdin(mut reader: impl Read) -> (Vec<u8>, bool) {
    let mut buffer = Vec::new();
    let mut chunk = [0_u8; 4096];
    let mut truncated = false;
    while buffer.len() <= MAX_STDIN_BYTES {
        let remaining = (MAX_STDIN_BYTES + 1) - buffer.len();
        let to_read = chunk.len().min(remaining);
        match reader.read(&mut chunk[..to_read]) {
            Ok(0) | Err(_) => break,
            Ok(read) => {
                buffer.extend_from_slice(&chunk[..read]);
                if buffer.len() > MAX_STDIN_BYTES {
                    buffer.truncate(MAX_STDIN_BYTES);
                    truncated = true;
                    break;
                }
            }
        }
    }
    (buffer, truncated)
}

pub(crate) fn evaluate_payload(host: GuardHost, input: &[u8]) -> GuardDecision {
    if input.is_empty() {
        return GuardDecision::Allow;
    }
    let Ok(payload) = serde_json::from_slice::<Value>(input) else {
        return GuardDecision::Allow;
    };
    let Some(command) = extract_command(host, &payload) else {
        return GuardDecision::Allow;
    };
    analyze_command(command, 0)
}

fn extract_command(host: GuardHost, payload: &Value) -> Option<&str> {
    match host {
        GuardHost::Agy => {
            let tool_call = payload.get("toolCall")?;
            let name = tool_call.get("name").and_then(Value::as_str)?;
            if name != "run_command" {
                return None;
            }
            let args = tool_call.get("args")?;
            args.get("CommandLine")
                .or_else(|| args.get("commandLine"))
                .or_else(|| args.get("command"))
                .and_then(Value::as_str)
        }
        GuardHost::Codex => {
            if let Some(event_name) = payload.get("hook_event_name").and_then(Value::as_str)
                && event_name != "PreToolUse"
            {
                return None;
            }
            let tool_input = payload.get("tool_input")?;
            tool_input
                .get("command")
                .or_else(|| tool_input.get("cmd"))
                .or_else(|| tool_input.get("CommandLine"))
                .and_then(Value::as_str)
        }
    }
}

fn analyze_command(command: &str, depth: usize) -> GuardDecision {
    if depth >= MAX_ANALYZE_DEPTH {
        return GuardDecision::Deny(DENY_REASON.to_owned());
    }
    if command.trim().is_empty() {
        return GuardDecision::Allow;
    }

    for sub in extract_command_substitutions(command) {
        if let GuardDecision::Deny(reason) = analyze_command(&sub, depth + 1) {
            return GuardDecision::Deny(reason);
        }
    }

    for segment in split_segments(command) {
        let tokens = tokenize_segment(&segment);
        if let GuardDecision::Deny(reason) = analyze_tokens(&tokens, depth) {
            return GuardDecision::Deny(reason);
        }
    }

    GuardDecision::Allow
}

fn analyze_tokens(tokens: &[String], depth: usize) -> GuardDecision {
    let mut index = 0;
    while index < tokens.len() {
        let token = tokens[index]
            .trim_start_matches(['(', '{'])
            .trim_end_matches([')', '}']);
        if token.is_empty()
            || token == "&"
            || token == "--"
            || token == "!"
            || is_env_assignment(token)
        {
            index += 1;
            continue;
        }
        let redir_skip = redirection_skip_count(token);
        if redir_skip > 0 {
            index += redir_skip;
            continue;
        }
        let cmd = resolved_command_name(token);
        if matches!(
            cmd.as_str(),
            "nohup"
                | "command"
                | "exec"
                | "if"
                | "then"
                | "elif"
                | "else"
                | "fi"
                | "do"
                | "done"
                | "while"
                | "until"
        ) {
            index = skip_wrapper_flags(tokens, index + 1, &[]);
            continue;
        }
        if cmd == "sudo" {
            index = skip_wrapper_flags(
                tokens,
                index + 1,
                &[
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
            );
            continue;
        }
        if cmd == "time" {
            index = skip_wrapper_flags(tokens, index + 1, &["-f", "-o"]);
            continue;
        }
        if cmd == "nice" {
            index = skip_wrapper_flags(tokens, index + 1, &["-n", "--adjustment"]);
            continue;
        }
        if cmd == "stdbuf" {
            index = skip_wrapper_flags(
                tokens,
                index + 1,
                &["-i", "--input", "-o", "--output", "-e", "--error"],
            );
            continue;
        }
        if cmd == "ionice" {
            index = skip_wrapper_flags(
                tokens,
                index + 1,
                &[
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
            );
            continue;
        }
        if cmd == "setsid" {
            index = skip_wrapper_flags(tokens, index + 1, &[]);
            continue;
        }
        if cmd == "chroot" {
            index = skip_wrapper_flags(tokens, index + 1, &["--userspec", "--groups"]);
            if index < tokens.len() {
                index += 1; // NEWROOT
            }
            continue;
        }
        if cmd == "timeout" {
            index =
                skip_wrapper_flags(tokens, index + 1, &["-s", "--signal", "-k", "--kill-after"]);
            if index < tokens.len() {
                index += 1; // duration
            }
            continue;
        }
        if cmd == "xargs" {
            index += 1;
            while index < tokens.len() && tokens[index].starts_with('-') {
                let flag = tokens[index].as_str();
                index += if matches!(flag, "-I" | "-L" | "-n" | "-P" | "-d" | "-a") {
                    2
                } else {
                    1
                };
            }
            continue;
        }
        if cmd == "eval" {
            if index + 1 < tokens.len() {
                let inner = tokens[index + 1..].join(" ");
                return analyze_command(&inner, depth + 1);
            }
            return GuardDecision::Allow;
        }
        if cmd == "env" {
            index += 1;
            while index < tokens.len() {
                let arg = tokens[index].as_str();
                if arg == "--" {
                    index += 1;
                    break;
                }
                if let Some(split_cmd) = arg
                    .strip_prefix("--split-string=")
                    .or_else(|| arg.strip_prefix("-S").filter(|s| !s.is_empty()))
                {
                    if let GuardDecision::Deny(reason) = analyze_command(split_cmd, depth + 1) {
                        return GuardDecision::Deny(reason);
                    }
                    index += 1;
                    continue;
                }
                if arg == "-S" || arg == "--split-string" {
                    if let Some(split_cmd) = tokens.get(index + 1)
                        && let GuardDecision::Deny(reason) = analyze_command(split_cmd, depth + 1)
                    {
                        return GuardDecision::Deny(reason);
                    }
                    index += 2;
                    continue;
                }
                if matches!(arg, "-u" | "--unset" | "-C" | "--chdir") {
                    index += 2;
                    continue;
                }
                if arg.starts_with('-') || is_env_assignment(arg) {
                    index += 1;
                    continue;
                }
                break;
            }
            continue;
        }

        if cmd == "agent-bridge" {
            return GuardDecision::Allow;
        }

        let rest = &tokens[index + 1..];
        if cmd == "cmd" {
            for (pos, arg) in rest.iter().enumerate() {
                if arg.eq_ignore_ascii_case("/c") || arg.eq_ignore_ascii_case("/k") {
                    if pos + 1 < rest.len() {
                        return analyze_command(&rest[pos + 1..].join(" "), depth + 1);
                    }
                    break;
                }
                if let Some(attached) = strip_prefix_ignore_ascii_case(arg, "/c")
                    .or_else(|| strip_prefix_ignore_ascii_case(arg, "/k"))
                {
                    let mut inner = String::from(attached);
                    for extra in &rest[pos + 1..] {
                        inner.push(' ');
                        inner.push_str(extra);
                    }
                    return analyze_command(&inner, depth + 1);
                }
            }
            return GuardDecision::Allow;
        }

        if matches!(cmd.as_str(), "powershell" | "pwsh") {
            for (pos, arg) in rest.iter().enumerate() {
                if is_ps_encoded_flag(arg)
                    && let Some(encoded) = rest.get(pos + 1)
                    && let Some(decoded) = decode_utf16le_base64(encoded)
                {
                    return analyze_command(&decoded, depth + 1);
                }
                if let Some(encoded) = extract_ps_encoded_attached(arg)
                    && let Some(decoded) = decode_utf16le_base64(encoded)
                {
                    return analyze_command(&decoded, depth + 1);
                }
                if is_ps_command_flag(arg) && pos + 1 < rest.len() {
                    return analyze_command(&rest[pos + 1..].join(" "), depth + 1);
                }
                if let Some(attached) = strip_prefix_ignore_ascii_case(arg, "-command") {
                    let mut inner = String::from(attached);
                    for extra in &rest[pos + 1..] {
                        inner.push(' ');
                        inner.push_str(extra);
                    }
                    return analyze_command(&inner, depth + 1);
                }
            }
            return GuardDecision::Allow;
        }

        if matches!(cmd.as_str(), "sh" | "bash" | "zsh" | "dash") {
            for (pos, arg) in rest.iter().enumerate() {
                if is_posix_dash_c(arg)
                    && let Some(inner) = rest.get(pos + 1)
                {
                    return analyze_command(inner, depth + 1);
                }
                if let Some(attached) = extract_posix_dash_c_attached(arg) {
                    return analyze_command(attached, depth + 1);
                }
            }
            return GuardDecision::Allow;
        }

        if matches!(cmd.as_str(), "npx" | "pnpx" | "bunx") {
            return check_package_runner(rest, depth);
        }

        if matches!(cmd.as_str(), "pnpm" | "npm") {
            let expected_sub = if cmd == "pnpm" { "dlx" } else { "exec" };
            let sub_idx = skip_wrapper_flags(rest, 0, &["-C", "--prefix", "--dir"]);
            if rest.get(sub_idx).is_some_and(|a| a == expected_sub) {
                return check_package_runner(&rest[sub_idx + 1..], depth);
            }
            return GuardDecision::Allow;
        }

        if cmd == "codex" || unescaped_command_basename_lower(token) == "codex" {
            if is_allowed_codex_version_only(rest) {
                return GuardDecision::Allow;
            }
            return GuardDecision::Deny(DENY_REASON.to_owned());
        }

        return GuardDecision::Allow;
    }
    GuardDecision::Allow
}

fn check_package_runner(args: &[String], depth: usize) -> GuardDecision {
    let mut i = 0;
    while i < args.len() {
        let arg = args[i].as_str();
        if arg == "--" {
            i += 1;
            break;
        }
        if let Some(call_cmd) = arg
            .strip_prefix("--call=")
            .or_else(|| arg.strip_prefix("-c="))
            .or_else(|| arg.strip_prefix("-c").filter(|s| !s.is_empty()))
        {
            return analyze_command(call_cmd, depth + 1);
        }
        if matches!(arg, "-c" | "--call") {
            if let Some(call_cmd) = args.get(i + 1) {
                return analyze_command(call_cmd, depth + 1);
            }
            return GuardDecision::Allow;
        }
        if matches!(
            arg,
            "-p" | "--package" | "-w" | "--workspace" | "--registry"
        ) {
            i += 2;
            continue;
        }
        if arg.starts_with('-') {
            i += 1;
            continue;
        }
        if is_codex_package_spec(arg) {
            if is_allowed_codex_version_only(&args[i + 1..]) {
                return GuardDecision::Allow;
            }
            return GuardDecision::Deny(DENY_REASON.to_owned());
        }
        return GuardDecision::Allow;
    }
    if let Some(pkg) = args.get(i)
        && is_codex_package_spec(pkg)
    {
        if is_allowed_codex_version_only(&args[i + 1..]) {
            return GuardDecision::Allow;
        }
        return GuardDecision::Deny(DENY_REASON.to_owned());
    }
    GuardDecision::Allow
}

fn skip_wrapper_flags(tokens: &[String], mut index: usize, value_flags: &[&str]) -> usize {
    while index < tokens.len() {
        let arg = tokens[index].as_str();
        if arg == "--" {
            return index + 1;
        }
        if !arg.starts_with('-') {
            break;
        }
        index += if value_flags.contains(&arg) { 2 } else { 1 };
    }
    index
}

fn is_allowed_codex_version_only(args: &[String]) -> bool {
    !args.is_empty() && args.iter().all(|arg| arg == "--version" || arg == "-V")
}

fn is_ps_encoded_flag(arg: &str) -> bool {
    let lower = arg.to_ascii_lowercase();
    let Some(flag) = lower.strip_prefix('-') else {
        return false;
    };
    !flag.is_empty() && ("encodedcommand".starts_with(flag) || flag == "ec")
}

fn is_ps_command_flag(arg: &str) -> bool {
    let lower = arg.to_ascii_lowercase();
    let Some(flag) = lower.strip_prefix('-') else {
        return false;
    };
    !flag.is_empty() && "command".starts_with(flag)
}

fn is_codex_package_spec(spec: &str) -> bool {
    let lower = spec.to_ascii_lowercase();
    let base = if let Some(rest) = lower.strip_prefix("@openai/codex") {
        rest.is_empty() || rest.starts_with('@')
    } else {
        false
    };
    if base {
        return true;
    }
    let name = command_basename_lower(spec);
    name == "codex" || name.starts_with("codex@")
}

fn is_posix_dash_c(arg: &str) -> bool {
    arg.starts_with('-')
        && !arg.starts_with("--")
        && arg.len() >= 2
        && arg[1..].bytes().all(|b| b.is_ascii_alphabetic())
        && arg[1..].contains('c')
}

fn decode_utf16le_base64(encoded: &str) -> Option<String> {
    let bytes = BASE64.decode(encoded.trim()).ok()?;
    let (chunks, remainder) = bytes.as_chunks::<2>();
    if !remainder.is_empty() {
        return None;
    }
    let units = chunks
        .iter()
        .map(|&pair| u16::from_le_bytes(pair))
        .collect::<Vec<_>>();
    String::from_utf16(&units).ok()
}
