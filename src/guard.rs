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
mod wrappers;

use parse::{
    extract_command_substitutions, extract_posix_dash_c_attached, extract_ps_encoded_attached,
    is_allowed_codex_version_only, is_codex_package_spec, is_env_assignment, is_posix_dash_c,
    is_ps_command_flag, is_ps_encoded_flag, redirection_skip_count, resolved_command_name,
    split_segments, strip_prefix_ignore_ascii_case, tokenize_segment,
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
            Ok(0) => break,
            Err(err) if err.kind() == io::ErrorKind::Interrupted => continue,
            Err(_) => {
                truncated = true;
                break;
            }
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

    let Ok(subs) = extract_command_substitutions(command) else {
        return GuardDecision::Deny(DENY_REASON.to_owned());
    };
    for sub in subs {
        if let GuardDecision::Deny(reason) = analyze_command(&sub, depth + 1) {
            return GuardDecision::Deny(reason);
        }
    }

    let mut prev_segment: Option<String> = None;
    for (segment, pipe_fed) in split_segments(command) {
        let tokens = tokenize_segment(&segment);
        let pipe_src = pipe_fed.then_some(prev_segment.as_deref()).flatten();
        if let GuardDecision::Deny(reason) = analyze_tokens(&tokens, depth, pipe_src) {
            return GuardDecision::Deny(reason);
        }
        prev_segment = Some(segment);
    }

    GuardDecision::Allow
}

fn analyze_tokens(tokens: &[String], depth: usize, pipe_src: Option<&str>) -> GuardDecision {
    let mut index = 0;
    while index < tokens.len() {
        let raw_token = tokens[index].as_str();
        if raw_token.ends_with("()")
            || raw_token.ends_with("(){")
            || tokens
                .get(index + 1)
                .is_some_and(|next| next == "()" || next == "(){")
        {
            index += if raw_token.ends_with("()") || raw_token.ends_with("(){") {
                1
            } else {
                2
            };
            continue;
        }
        let token = raw_token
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
        if cmd == "function" {
            index += if index + 1 < tokens.len() { 2 } else { 1 };
            continue;
        }
        if let Some(spec) = wrappers::find_wrapper_spec(&cmd) {
            if let Some(decision) = check_wrapper_command_flags(&tokens[index + 1..], spec, depth) {
                return decision;
            }
            let (mut pos_idx, saw_skip_guard_flag) = wrappers::skip_wrapper_flags_with_trace(
                tokens,
                index + 1,
                spec.value_flags,
                spec.skip_unless,
            );
            if !saw_skip_guard_flag {
                for _ in 0..spec.positional_skips {
                    if pos_idx < tokens.len() {
                        pos_idx += 1;
                    }
                }
                if spec.positional_skips > 0 {
                    pos_idx = wrappers::skip_wrapper_flags(tokens, pos_idx, spec.value_flags);
                }
            }
            index = pos_idx;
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

        if wrappers::POSIX_SHELLS.contains(&cmd.as_str()) {
            for (pos, arg) in rest.iter().enumerate() {
                if is_posix_dash_c(arg)
                    && let Some(inner) = rest.get(pos + 1)
                {
                    return analyze_command(inner, depth + 1);
                }
                if let Some(attached) = extract_posix_dash_c_attached(arg) {
                    return analyze_command(attached, depth + 1);
                }
                if arg == "<<<"
                    && let Some(here_str) = rest.get(pos + 1)
                {
                    return analyze_command(here_str, depth + 1);
                }
                if let Some(here_str) = arg.strip_prefix("<<<").filter(|s| !s.is_empty()) {
                    return analyze_command(here_str, depth + 1);
                }
                if arg.starts_with("<(") {
                    return GuardDecision::Deny(DENY_REASON.to_owned());
                }
            }
            if let Some(upstream) = pipe_src {
                let up_tokens = tokenize_segment(upstream);
                if up_tokens.len() > 1 {
                    for arg in &up_tokens[1..] {
                        if let GuardDecision::Deny(reason) = analyze_command(arg, depth + 1) {
                            return GuardDecision::Deny(reason);
                        }
                    }
                    return analyze_command(&up_tokens[1..].join(" "), depth + 1);
                }
            }
            return GuardDecision::Allow;
        }

        if wrappers::PACKAGE_RUNNERS.contains(&cmd.as_str()) {
            return check_package_runner(rest, depth);
        }

        if wrappers::PACKAGE_MANAGERS.contains(&cmd.as_str()) {
            let selector_flags: &[&str] = match cmd.as_str() {
                "pnpm" => &["-C", "--dir", "-F", "--filter", "--prefix"],
                "npm" => &["-C", "--prefix", "--dir", "-w", "--workspace"],
                _ => &["-C", "--cwd", "--prefix", "--dir"],
            };
            let sub_idx = wrappers::skip_wrapper_flags(rest, 0, selector_flags);
            if let Some(sub) = rest.get(sub_idx)
                && ((cmd == "npm" && sub == "exec")
                    || (matches!(cmd.as_str(), "pnpm" | "yarn")
                        && matches!(sub.as_str(), "dlx" | "exec")))
            {
                return check_package_runner(&rest[sub_idx + 1..], depth);
            }
            return GuardDecision::Allow;
        }

        if cmd == "find" {
            let mut i = 0;
            while i < rest.len() {
                if matches!(rest[i].as_str(), "-exec" | "-execdir" | "-ok" | "-okdir") {
                    let clause_start = i + 1;
                    let clause_end = rest[clause_start..]
                        .iter()
                        .position(|t| t == ";" || t == "\\;" || t == "+")
                        .map_or(rest.len(), |offset| clause_start + offset);
                    if clause_start < clause_end
                        && let GuardDecision::Deny(reason) =
                            analyze_tokens(&rest[clause_start..clause_end], depth + 1, None)
                    {
                        return GuardDecision::Deny(reason);
                    }
                    i = clause_end + 1;
                    continue;
                }
                i += 1;
            }
            return GuardDecision::Allow;
        }

        if cmd == "codex" {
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
            "-p" | "--package"
                | "-w"
                | "--workspace"
                | "--registry"
                | "-F"
                | "--filter"
                | "--cwd"
                | "-C"
                | "--dir"
                | "--prefix"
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

fn check_wrapper_command_flags(
    rest: &[String],
    spec: &wrappers::WrapperSpec,
    depth: usize,
) -> Option<GuardDecision> {
    if spec.command_flags.is_empty() {
        return None;
    }
    let mut i = 0;
    while i < rest.len() {
        let arg = rest[i].as_str();
        if arg == "--" {
            break;
        }
        if spec.command_flags.contains(&arg) {
            if let Some(cmd_str) = rest.get(i + 1)
                && let GuardDecision::Deny(reason) = analyze_command(cmd_str, depth + 1)
            {
                return Some(GuardDecision::Deny(reason));
            }
            i += 2;
            continue;
        }
        if let Some(eq_val) = spec
            .command_flags
            .iter()
            .filter_map(|flag| arg.strip_prefix(flag).and_then(|s| s.strip_prefix('=')))
            .next()
            && let GuardDecision::Deny(reason) = analyze_command(eq_val, depth + 1)
        {
            return Some(GuardDecision::Deny(reason));
        }
        if let Some(attached) = arg.strip_prefix("-c").filter(|s| !s.is_empty())
            && spec.command_flags.contains(&"-c")
            && let GuardDecision::Deny(reason) = analyze_command(attached, depth + 1)
        {
            return Some(GuardDecision::Deny(reason));
        }
        i += if spec.value_flags.contains(&arg) {
            2
        } else {
            1
        };
    }
    None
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
