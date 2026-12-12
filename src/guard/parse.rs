pub(super) fn split_segments(command: &str) -> Vec<String> {
    let mut segments = Vec::new();
    let mut current = String::new();
    let mut chars = command.chars().peekable();
    let mut in_single = false;
    let mut in_double = false;
    let mut subshell_depth = 0_usize;

    while let Some(ch) = chars.next() {
        if in_single {
            current.push(ch);
            if ch == '\'' {
                in_single = false;
            }
            continue;
        }
        if in_double {
            current.push(ch);
            if ch == '\\'
                && let Some(next) = chars.peek().copied()
                && (next == '"' || next == '\\')
            {
                current.push(next);
                chars.next();
            } else if ch == '"' {
                in_double = false;
            }
            continue;
        }

        match ch {
            '\'' => {
                in_single = true;
                current.push(ch);
            }
            '"' => {
                in_double = true;
                current.push(ch);
            }
            '$' | '<' | '>' if chars.peek() == Some(&'(') => {
                subshell_depth += 1;
                current.push(ch);
                if let Some(paren) = chars.next() {
                    current.push(paren);
                }
            }
            ')' if subshell_depth > 0 => {
                subshell_depth -= 1;
                current.push(ch);
            }
            ';' | '\r' | '\n' if subshell_depth == 0 => {
                if !current.trim().is_empty() {
                    segments.push(std::mem::take(&mut current));
                } else {
                    current.clear();
                }
            }
            '|' if subshell_depth == 0 => {
                if chars.peek() == Some(&'|') {
                    chars.next();
                }
                if !current.trim().is_empty() {
                    segments.push(std::mem::take(&mut current));
                } else {
                    current.clear();
                }
            }
            '&' if subshell_depth == 0 => {
                if current.ends_with('>') || current.ends_with('<') {
                    current.push('&');
                } else if chars.peek() == Some(&'&') {
                    chars.next();
                    if !current.trim().is_empty() {
                        segments.push(std::mem::take(&mut current));
                    } else {
                        current.clear();
                    }
                } else if !current.trim().is_empty() {
                    segments.push(std::mem::take(&mut current));
                } else {
                    current.push('&');
                }
            }
            _ => current.push(ch),
        }
    }

    if !current.trim().is_empty() {
        segments.push(current);
    }
    segments
}

pub(super) fn tokenize_segment(segment: &str) -> Vec<String> {
    let mut tokens = Vec::new();
    let mut current = String::new();
    let mut has_token = false;
    let mut chars = segment.chars().peekable();
    let mut in_single = false;
    let mut in_double = false;

    while let Some(ch) = chars.next() {
        if in_single {
            if ch == '\'' {
                in_single = false;
            } else {
                current.push(ch);
            }
            has_token = true;
            continue;
        }
        if in_double {
            if ch == '\\'
                && let Some(next) = chars.peek().copied()
                && (next == '"' || next == '\\')
            {
                current.push(next);
                chars.next();
            } else if ch == '"' {
                in_double = false;
            } else {
                current.push(ch);
            }
            has_token = true;
            continue;
        }

        match ch {
            '\'' => {
                in_single = true;
                has_token = true;
            }
            '"' => {
                in_double = true;
                has_token = true;
            }
            c if c.is_whitespace() => {
                if has_token {
                    tokens.push(std::mem::take(&mut current));
                    has_token = false;
                }
            }
            _ => {
                current.push(ch);
                has_token = true;
            }
        }
    }

    if has_token {
        tokens.push(current);
    }
    tokens
}

pub(super) fn extract_command_substitutions(command: &str) -> Vec<String> {
    let mut out = Vec::new();
    let mut chars = command.chars().peekable();
    let mut in_single = false;
    let mut in_double = false;

    while let Some(ch) = chars.next() {
        if in_single {
            if ch == '\'' {
                in_single = false;
            }
            continue;
        }
        if in_double {
            if ch == '\\'
                && let Some(next) = chars.peek().copied()
                && (next == '"' || next == '\\' || next == '$' || next == '`')
            {
                chars.next();
                continue;
            }
            if ch == '"' {
                in_double = false;
                continue;
            }
        }
        match ch {
            '\'' if !in_double => in_single = true,
            '"' if !in_double => in_double = true,
            '$' if chars.peek() == Some(&'(') => {
                extract_paren_body(&mut chars, &mut out);
            }
            '<' | '>' if !in_double && chars.peek() == Some(&'(') => {
                extract_paren_body(&mut chars, &mut out);
            }
            '`' => {
                let mut inner = String::new();
                for sub_ch in chars.by_ref() {
                    if sub_ch == '`' {
                        break;
                    }
                    inner.push(sub_ch);
                }
                if !inner.trim().is_empty() {
                    out.push(inner);
                }
            }
            _ => {}
        }
    }
    out
}

fn extract_paren_body(chars: &mut std::iter::Peekable<std::str::Chars<'_>>, out: &mut Vec<String>) {
    chars.next();
    let mut depth = 1_usize;
    let mut inner = String::new();
    for sub_ch in chars.by_ref() {
        if sub_ch == '(' {
            depth += 1;
        } else if sub_ch == ')' {
            depth -= 1;
            if depth == 0 {
                break;
            }
        }
        inner.push(sub_ch);
    }
    if !inner.trim().is_empty() {
        out.push(inner);
    }
}

pub(super) fn resolved_command_name(token: &str) -> String {
    let cmd = command_basename_lower(token);
    if !token.contains('\\') || cmd == "codex" || is_known_dispatch_cmd(&cmd) {
        return cmd;
    }
    let unescaped = unescaped_command_basename_lower(token);
    if unescaped == "codex" || is_known_dispatch_cmd(&unescaped) {
        unescaped
    } else {
        cmd
    }
}

fn is_known_dispatch_cmd(cmd: &str) -> bool {
    matches!(
        cmd,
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
            | "sudo"
            | "time"
            | "nice"
            | "stdbuf"
            | "ionice"
            | "setsid"
            | "chroot"
            | "timeout"
            | "xargs"
            | "eval"
            | "env"
            | "agent-bridge"
            | "cmd"
            | "powershell"
            | "pwsh"
            | "sh"
            | "bash"
            | "zsh"
            | "dash"
            | "npx"
            | "pnpx"
            | "bunx"
            | "pnpm"
            | "npm"
    )
}

pub(super) fn strip_prefix_ignore_ascii_case<'a>(s: &'a str, prefix: &str) -> Option<&'a str> {
    (s.len() > prefix.len()
        && s.is_char_boundary(prefix.len())
        && s[..prefix.len()].eq_ignore_ascii_case(prefix))
    .then(|| &s[prefix.len()..])
}

pub(super) fn extract_ps_encoded_attached(arg: &str) -> Option<&str> {
    strip_prefix_ignore_ascii_case(arg, "-encodedcommand")
        .or_else(|| strip_prefix_ignore_ascii_case(arg, "-enc"))
        .or_else(|| strip_prefix_ignore_ascii_case(arg, "-ec"))
}

pub(super) fn extract_posix_dash_c_attached(arg: &str) -> Option<&str> {
    if !arg.starts_with('-') || arg.starts_with("--") {
        return None;
    }
    let bytes = arg.as_bytes();
    let mut idx = 1;
    while idx < bytes.len() {
        if bytes[idx] == b'c' {
            return (idx + 1 < bytes.len()).then(|| &arg[idx + 1..]);
        }
        if !bytes[idx].is_ascii_alphabetic() {
            return None;
        }
        idx += 1;
    }
    None
}

pub(super) fn redirection_skip_count(token: &str) -> usize {
    let rest = token.trim_start_matches(|c: char| c.is_ascii_digit());
    let op = if let Some(after) = rest.strip_prefix(">>").or_else(|| rest.strip_prefix("<<")) {
        after
    } else if let Some(after) = rest
        .strip_prefix(">&")
        .or_else(|| rest.strip_prefix("<&"))
        .or_else(|| rest.strip_prefix(">|"))
        .or_else(|| rest.strip_prefix("<>"))
    {
        after
    } else if let Some(after) = rest.strip_prefix('>').or_else(|| rest.strip_prefix('<')) {
        after
    } else if let Some(after) = token.strip_prefix("&>") {
        after
    } else {
        return 0;
    };
    if op.is_empty() { 2 } else { 1 }
}

pub(super) fn is_env_assignment(token: &str) -> bool {
    let Some((name, _)) = token.split_once('=') else {
        return false;
    };
    !name.is_empty()
        && name
            .bytes()
            .enumerate()
            .all(|(i, b)| b == b'_' || b.is_ascii_alphabetic() || (i > 0 && b.is_ascii_digit()))
}

pub(super) fn command_basename_lower(token: &str) -> String {
    let base = token.rsplit(['/', '\\']).next().unwrap_or(token);
    let lower = base.to_ascii_lowercase();
    for suffix in [".exe", ".cmd", ".bat", ".ps1", ".sh"] {
        if let Some(stripped) = lower.strip_suffix(suffix) {
            return stripped.to_owned();
        }
    }
    lower
}

pub(super) fn unescaped_command_basename_lower(token: &str) -> String {
    let mut unescaped = String::with_capacity(token.len());
    let mut chars = token.chars();
    while let Some(ch) = chars.next() {
        if ch == '\\' {
            if let Some(next) = chars.next() {
                unescaped.push(next);
            }
        } else {
            unescaped.push(ch);
        }
    }
    command_basename_lower(&unescaped)
}
