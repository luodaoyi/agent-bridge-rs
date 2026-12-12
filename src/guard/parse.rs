pub(super) fn split_segments(command: &str) -> Vec<(String, bool)> {
    let mut segments = Vec::new();
    let mut current = String::new();
    let mut chars = command.chars().peekable();
    let mut in_single = false;
    let mut in_double = false;
    let mut in_ansi_c = false;
    let mut subshell_depth = 0_usize;
    let mut next_pipe_fed = false;

    while let Some(ch) = chars.next() {
        if in_ansi_c {
            current.push(ch);
            if ch == '\\'
                && let Some(next) = chars.next()
            {
                current.push(next);
            } else if ch == '\'' {
                in_ansi_c = false;
            }
            continue;
        }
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
            '$' if chars.peek() == Some(&'\'') => {
                chars.next();
                current.push('$');
                current.push('\'');
                in_ansi_c = true;
            }
            '$' if chars.peek() == Some(&'"') => {
                chars.next();
                current.push('$');
                current.push('"');
                in_double = true;
            }
            '\'' => {
                in_single = true;
                current.push(ch);
            }
            '"' => {
                in_double = true;
                current.push(ch);
            }
            '\\' if subshell_depth == 0 => {
                current.push(ch);
                if let Some(&next) = chars.peek()
                    && matches!(next, ';' | '|' | '&' | '\\' | '\'' | '"')
                {
                    current.push(next);
                    chars.next();
                }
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
                    segments.push((std::mem::take(&mut current), next_pipe_fed));
                } else {
                    current.clear();
                }
                next_pipe_fed = false;
            }
            '|' if subshell_depth == 0 => {
                let is_or = chars.peek() == Some(&'|');
                if is_or {
                    chars.next();
                }
                if !current.trim().is_empty() {
                    segments.push((std::mem::take(&mut current), next_pipe_fed));
                } else {
                    current.clear();
                }
                next_pipe_fed = !is_or;
            }
            '&' if subshell_depth == 0 => {
                if current.ends_with('>') || current.ends_with('<') {
                    current.push('&');
                } else if chars.peek() == Some(&'&') {
                    chars.next();
                    if !current.trim().is_empty() {
                        segments.push((std::mem::take(&mut current), next_pipe_fed));
                    } else {
                        current.clear();
                    }
                    next_pipe_fed = false;
                } else if !current.trim().is_empty() {
                    segments.push((std::mem::take(&mut current), next_pipe_fed));
                    next_pipe_fed = false;
                } else {
                    current.push('&');
                }
            }
            _ => current.push(ch),
        }
    }

    if !current.trim().is_empty() {
        segments.push((current, next_pipe_fed));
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
    let mut in_ansi_c = false;

    while let Some(ch) = chars.next() {
        if in_ansi_c {
            if ch == '\'' {
                in_ansi_c = false;
            } else if ch == '\\' {
                current.push(decode_ansi_c_escape(&mut chars));
            } else {
                current.push(ch);
            }
            has_token = true;
            continue;
        }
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
            '$' if chars.peek() == Some(&'\'') => {
                chars.next();
                in_ansi_c = true;
                has_token = true;
            }
            '$' if chars.peek() == Some(&'"') => {
                chars.next();
                in_double = true;
                has_token = true;
            }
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

fn decode_ansi_c_escape(chars: &mut std::iter::Peekable<std::str::Chars<'_>>) -> char {
    let Some(esc) = chars.next() else {
        return '\\';
    };
    match esc {
        'a' => '\x07',
        'b' => '\x08',
        'e' | 'E' => '\x1b',
        'f' => '\x0c',
        'n' => '\n',
        'r' => '\r',
        't' => '\t',
        'v' => '\x0b',
        '\\' => '\\',
        '\'' => '\'',
        '"' => '"',
        'x' => decode_hex_escape(chars, 2).unwrap_or('x'),
        'u' => decode_hex_escape(chars, 4).unwrap_or('u'),
        'U' => decode_hex_escape(chars, 8).unwrap_or('U'),
        '0'..='7' => {
            let mut val = (esc as u32) - ('0' as u32);
            for _ in 0..2 {
                let Some(&next @ '0'..='7') = chars.peek() else {
                    break;
                };
                chars.next();
                val = (val << 3) | ((next as u32) - ('0' as u32));
            }
            char::from_u32(val & 0xff).unwrap_or(esc)
        }
        other => other,
    }
}

fn decode_hex_escape(
    chars: &mut std::iter::Peekable<std::str::Chars<'_>>,
    max_digits: usize,
) -> Option<char> {
    let mut val: u32 = 0;
    let mut count = 0;
    while count < max_digits {
        let Some(&ch) = chars.peek() else {
            break;
        };
        let Some(digit) = ch.to_digit(16) else {
            break;
        };
        chars.next();
        val = (val << 4) | digit;
        count += 1;
    }
    (count > 0).then(|| char::from_u32(val)).flatten()
}

pub(super) fn extract_command_substitutions(command: &str) -> Result<Vec<String>, ()> {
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
                extract_paren_body(&mut chars, &mut out)?;
            }
            '<' | '>' if !in_double && chars.peek() == Some(&'(') => {
                extract_paren_body(&mut chars, &mut out)?;
            }
            '`' => {
                let mut inner = String::new();
                let mut closed = false;
                for sub_ch in chars.by_ref() {
                    if sub_ch == '`' {
                        closed = true;
                        break;
                    }
                    inner.push(sub_ch);
                }
                if !closed {
                    return Err(());
                }
                if !inner.trim().is_empty() {
                    out.push(inner);
                }
            }
            _ => {}
        }
    }
    Ok(out)
}

fn extract_paren_body(
    chars: &mut std::iter::Peekable<std::str::Chars<'_>>,
    out: &mut Vec<String>,
) -> Result<(), ()> {
    chars.next();
    let mut depth = 1_usize;
    let mut inner = String::new();
    let mut in_single = false;
    let mut in_double = false;
    while let Some(sub_ch) = chars.next() {
        if in_single {
            inner.push(sub_ch);
            if sub_ch == '\'' {
                in_single = false;
            }
            continue;
        }
        if in_double {
            inner.push(sub_ch);
            if sub_ch == '\\'
                && let Some(next) = chars.next()
            {
                inner.push(next);
            } else if sub_ch == '"' {
                in_double = false;
            }
            continue;
        }
        match sub_ch {
            '\'' => in_single = true,
            '"' => in_double = true,
            '\\' => {
                inner.push(sub_ch);
                if let Some(next) = chars.next() {
                    inner.push(next);
                }
                continue;
            }
            '(' => depth += 1,
            ')' => {
                depth -= 1;
                if depth == 0 {
                    if !inner.trim().is_empty() {
                        out.push(inner);
                    }
                    return Ok(());
                }
            }
            _ => {}
        }
        inner.push(sub_ch);
    }
    Err(())
}

pub(super) fn resolved_command_name(token: &str) -> String {
    let token = token.split(['>', '<']).next().unwrap_or(token);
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
    super::wrappers::find_wrapper_spec(cmd).is_some()
        || matches!(
            cmd,
            "eval"
                | "env"
                | "agent-bridge"
                | "cmd"
                | "powershell"
                | "pwsh"
                | "sh"
                | "bash"
                | "zsh"
                | "dash"
                | "fish"
                | "ksh"
                | "csh"
                | "tcsh"
                | "npx"
                | "pnpx"
                | "bunx"
                | "pnpm"
                | "npm"
                | "yarn"
                | "find"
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

fn scan_posix_short_flags(arg: &str) -> Option<&str> {
    if !arg.starts_with('-') || arg.starts_with("--") || arg.len() < 2 {
        return None;
    }
    let bytes = arg.as_bytes();
    let mut idx = 1;
    while idx < bytes.len() {
        if bytes[idx] == b'O' || bytes[idx] == b'o' {
            return None;
        }
        if bytes[idx] == b'c' {
            return Some(&arg[idx + 1..]);
        }
        if !bytes[idx].is_ascii_alphabetic() {
            return None;
        }
        idx += 1;
    }
    None
}

pub(super) fn extract_posix_dash_c_attached(arg: &str) -> Option<&str> {
    scan_posix_short_flags(arg).filter(|tail| !tail.is_empty())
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

fn unescaped_command_basename_lower(token: &str) -> String {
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

pub(super) fn is_allowed_codex_version_only(args: &[String]) -> bool {
    !args.is_empty() && args.iter().all(|arg| arg == "--version" || arg == "-V")
}

pub(super) fn is_ps_encoded_flag(arg: &str) -> bool {
    let lower = arg.to_ascii_lowercase();
    let Some(flag) = lower.strip_prefix('-') else {
        return false;
    };
    !flag.is_empty() && ("encodedcommand".starts_with(flag) || flag == "ec")
}

pub(super) fn is_ps_command_flag(arg: &str) -> bool {
    let lower = arg.to_ascii_lowercase();
    let Some(flag) = lower.strip_prefix('-') else {
        return false;
    };
    !flag.is_empty() && "command".starts_with(flag)
}

pub(super) fn is_codex_package_spec(spec: &str) -> bool {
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

pub(super) fn is_posix_dash_c(arg: &str) -> bool {
    scan_posix_short_flags(arg)
        .is_some_and(|tail| tail.is_empty() || tail.bytes().all(|b| b.is_ascii_alphabetic()))
}
