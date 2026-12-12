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
