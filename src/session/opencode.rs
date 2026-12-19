use std::collections::HashSet;

use anyhow::{Context, Result, bail};
use serde::Deserialize;

#[derive(Deserialize)]
struct Event<'a> {
    #[serde(rename = "type")]
    kind: &'a str,
    #[serde(rename = "sessionID")]
    session: &'a str,
    #[serde(borrow)]
    part: Option<Part<'a>>,
}

#[derive(Deserialize)]
struct Part<'a> {
    #[serde(rename = "type")]
    kind: &'a str,
    #[serde(rename = "sessionID")]
    session: &'a str,
    #[serde(rename = "messageID")]
    message: Option<&'a str>,
    id: Option<&'a str>,
    text: Option<String>,
    reason: Option<&'a str>,
}

pub(super) fn parse_reply(stdout: &[u8]) -> Result<String> {
    // Each upstream event is written as one line; a missing terminator is not
    // proof that the final event was completely delivered.
    if !stdout.ends_with(b"\n") {
        bail!("OpenCode did not return a complete JSONL event stream");
    }
    let text = std::str::from_utf8(stdout).context("OpenCode output was not valid UTF-8")?;
    let mut session = None;
    let mut reply = String::new();
    let mut reply_message = None;
    let mut final_message = None;
    let mut reply_parts = HashSet::new();
    for line in text.lines() {
        let event: Event<'_> =
            serde_json::from_str(line).context("invalid OpenCode JSONL event")?;
        if event.session.trim().is_empty() || event.session != *session.get_or_insert(event.session)
        {
            bail!("OpenCode event session could not be attributed to this invocation");
        }
        if event.kind == "error" {
            bail!("OpenCode reported an error; no report was published");
        }
        let part = event.part.context("OpenCode event had no part")?;
        if part.session != event.session {
            bail!("OpenCode part session did not match its event");
        }
        if let Some(message) = final_message
            && (event.kind != "text" || part.message != Some(message))
        {
            bail!("OpenCode emitted an unrelated event after the final stop");
        }
        match (event.kind, part.kind) {
            ("text", "text") => {
                let message = part
                    .message
                    .filter(|id| !id.trim().is_empty())
                    .context("OpenCode text event had no assistant message ID")?;
                if reply_message != Some(message) {
                    reply.clear();
                    reply_parts.clear();
                    reply_message = Some(message);
                }
                let id = part
                    .id
                    .filter(|id| !id.trim().is_empty())
                    .context("OpenCode text event had no part ID")?;
                if !reply_parts.insert(id) {
                    bail!("OpenCode emitted a duplicate response part");
                }
                reply.push_str(&part.text.context("OpenCode text event had no response")?);
            }
            ("step_finish", "step-finish") if part.reason == Some("stop") => {
                let message = part
                    .message
                    .filter(|id| !id.trim().is_empty())
                    .context("OpenCode final stop had no assistant message ID")?;
                if reply_message != Some(message) {
                    reply.clear();
                    reply_parts.clear();
                    reply_message = None;
                }
                // v2 can reconcile pending text after emitting the live step end.
                final_message = Some(message);
            }
            ("step_start", "step-start") | ("step_finish", "step-finish") => {
                // Prior tool-step commentary is not the final assistant reply.
                reply.clear();
                reply_parts.clear();
                reply_message = None;
            }
            ("tool_use", "tool") | ("reasoning", "reasoning") => {}
            _ => bail!("unsupported OpenCode event; no report was published"),
        }
    }
    if final_message.is_none() || reply_message != final_message || reply.trim().is_empty() {
        bail!("OpenCode did not return a complete response with a final stop event");
    }
    Ok(reply)
}

#[cfg(test)]
mod tests {
    use super::*;

    const TEXT: &str = r#"{"type":"text","sessionID":"ses_1","part":{"type":"text","sessionID":"ses_1","messageID":"msg_1","id":"prt_1","text":"answer 中"}}"#;
    const STOP: &str = r#"{"type":"step_finish","sessionID":"ses_1","part":{"type":"step-finish","sessionID":"ses_1","messageID":"msg_1","reason":"stop"}}"#;

    #[test]
    fn complete_response_is_attributed_and_bounded_by_end_marker() {
        let complete = format!("{TEXT}\n{STOP}\n");
        assert_eq!(parse_reply(complete.as_bytes()).unwrap(), "answer 中");
        let interim = TEXT
            .replace("answer 中", "pre-tool commentary")
            .replace("msg_1", "msg_0");
        let tool_step = STOP.replace("stop", "tool-calls").replace("msg_1", "msg_0");
        let multi = format!("{interim}\n{tool_step}\n{TEXT}\n{STOP}\n");
        assert_eq!(parse_reply(multi.as_bytes()).unwrap(), "answer 中");
        let reconciled = format!("{STOP}\n{TEXT}\n");
        assert_eq!(parse_reply(reconciled.as_bytes()).unwrap(), "answer 中");
        let tail = TEXT.replace("prt_1", "prt_2").replace("answer 中", "tail");
        let split = format!("{TEXT}\n{STOP}\n{tail}\n");
        assert_eq!(parse_reply(split.as_bytes()).unwrap(), "answer 中tail");
        for bad in [
            format!("{TEXT}\n"),
            format!("{TEXT}\n{STOP}"),
            format!("{TEXT}\n{STOP}\n{TEXT}\n"),
            format!("{STOP}\n{}\n", TEXT.replace("msg_1", "msg_2")),
            format!("{TEXT}\n{STOP}\n").replace("stop", "length"),
            format!("{TEXT}\n{STOP}\n").replacen("ses_1\",\"messageID", "ses_2\",\"messageID", 1),
            format!("{TEXT}\n{}\n", STOP.replace("ses_1", "ses_2")),
            format!("{TEXT}\n{}\n", STOP.replace("msg_1", "msg_2")),
            format!("{TEXT}\n{}\n{STOP}\n", STOP.replace("stop", "tool-calls")),
            format!("{TEXT}\n{{\"type\":\"error\",\"sessionID\":\"ses_1\"}}\n{STOP}\n"),
        ] {
            assert!(parse_reply(bad.as_bytes()).is_err(), "{bad}");
        }
    }
}
