use std::io::Read;

use anyhow::{Context, Result, bail};
use serde_json::Value;

const COMPLETE: &str = "Copilot did not produce a complete successful result";

pub(super) fn parse_reply(stdout: &[u8]) -> Result<String> {
    let text = std::str::from_utf8(stdout).context("invalid Copilot JSONL encoding")?;
    let mut session = None;
    let mut answer = None;
    let mut terminal = false;
    for line in text.lines().filter(|line| !line.trim().is_empty()) {
        let event: Value = serde_json::from_str(line).context("invalid Copilot JSONL event")?;
        let kind = event["type"]
            .as_str()
            .context("missing Copilot event type")?;
        let data = &event["data"];
        if terminal {
            bail!(COMPLETE);
        }
        if kind == "session.error" {
            return Err(match data["errorType"].as_str() {
                Some("authentication") => anyhow::anyhow!("Copilot authentication unavailable"),
                Some("quota") => anyhow::anyhow!("Copilot quota exhausted"),
                Some("rate_limit") => anyhow::anyhow!("Copilot rate limited"),
                Some("permission") => anyhow::anyhow!("Copilot permission denied"),
                _ => anyhow::anyhow!("Copilot reported a session error"),
            });
        }
        if matches!(kind, "error" | "agent_error") {
            bail!("Copilot reported a session error");
        }
        match kind {
            "session.start" if session.is_none() => {
                session = data["sessionId"]
                    .as_str()
                    .filter(|id| !id.trim().is_empty())
                    .map(str::to_owned);
                if session.is_none()
                    || (event.get("sessionId").is_some()
                        && event["sessionId"].as_str() != session.as_deref())
                {
                    bail!(COMPLETE);
                }
            }
            "session.start" => bail!(COMPLETE),
            _ if session.is_none() => bail!(COMPLETE),
            _ => {
                if (event.get("sessionId").is_some()
                    && event["sessionId"].as_str() != session.as_deref())
                    || (data.get("sessionId").is_some()
                        && data["sessionId"].as_str() != session.as_deref())
                {
                    bail!(COMPLETE);
                }
                match kind {
                    "assistant.message" if data["parentToolCallId"].is_null() => {
                        let no_tools = match data.get("toolRequests") {
                            None | Some(Value::Null) => true,
                            Some(Value::Array(tools)) => tools.is_empty(),
                            _ => false,
                        };
                        answer = if no_tools {
                            data["content"]
                                .as_str()
                                .filter(|text| !text.trim().is_empty())
                                .map(str::to_owned)
                        } else {
                            None
                        };
                    }
                    "result" => {
                        if event.get("outcome").is_some_and(|value| !value.is_null())
                            || event.get("blocker").is_some_and(|value| !value.is_null())
                        {
                            bail!("Copilot reported a blocked result");
                        }
                        if event["sessionId"].as_str() != session.as_deref()
                            || event["exitCode"].as_i64() != Some(0)
                            || event.get("error").is_some_and(|error| !error.is_null())
                            || event
                                .get("isError")
                                .is_some_and(|flag| flag.as_bool() != Some(false))
                            || event
                                .get("success")
                                .is_some_and(|flag| flag.as_bool() != Some(true))
                        {
                            bail!(COMPLETE);
                        }
                        terminal = true;
                    }
                    _ => {}
                }
            }
        }
    }
    if !terminal || !text.ends_with('\n') {
        bail!(COMPLETE);
    }
    answer.context(COMPLETE)
}

pub(super) fn read_auth_failure(mut stderr: impl std::io::Read) -> bool {
    // Drain every byte without retaining diagnostic or credential payloads.
    // Only recognize the exact standalone missing-auth diagnostic.
    let mut prefix = Vec::new();
    if stderr
        .by_ref()
        .take(16 * 1024)
        .read_to_end(&mut prefix)
        .is_err()
        || std::io::copy(&mut stderr, &mut std::io::sink()).is_err()
    {
        return false;
    }
    const MISSING: &[u8] = b"Error: No authentication information found.";
    prefix.split_inclusive(|byte| *byte == b'\n').any(|line| {
        line.strip_suffix(b"\n")
            .is_some_and(|line| line.strip_suffix(b"\r").unwrap_or(line) == MISSING)
    }) || prefix.as_slice() == MISSING
}

#[cfg(test)]
mod tests {
    use super::*;

    const START: &str = r#"{"type":"session.start","data":{"sessionId":"native-id"}}"#;
    const REPLY: &str =
        r#"{"type":"assistant.message","data":{"content":"answer 中","toolRequests":[]}}"#;
    const END: &str = r#"{"type":"result","sessionId":"native-id","exitCode":0}"#;

    #[test]
    fn requires_one_native_session_final_result_and_root_assistant_answer() {
        let partial =
            r#"{"type":"assistant.message","data":{"content":"not final","toolRequests":[{}]}}"#;
        let nested = r#"{"type":"assistant.message","data":{"content":"not root","parentToolCallId":"sub"}}"#;
        assert_eq!(
            parse_reply(format!("{START}\n{partial}\n{REPLY}\n{nested}\n{END}\n").as_bytes())
                .unwrap(),
            "answer 中"
        );
        for stream in [
            format!("{START}\n{REPLY}\n"),
            format!("{START}\n{REPLY}\n{END}"),
            format!("{START}\n{REPLY}\n{END}\n{END}\n"),
            format!(
                "{START}\n{REPLY}\n{}\n",
                END.replace("exitCode\":0", "exitCode\":2")
            ),
            format!("{START}\n{REPLY}\n{{\"type\":\"result\",\"sessionId\":\"native-id\"}}\n"),
            format!("{START}\n{REPLY}\n{partial}\n{END}\n"),
            format!("{START}\n{nested}\n{END}\n"),
            format!(
                "{START}\n{REPLY}\n{{\"type\":\"result\",\"sessionId\":\"native-id\",\"exitCode\":0,\"success\":false}}\n",
            ),
            format!(
                "{START}\n{{\"type\":\"assistant.message\",\"data\":{{\"sessionId\":\"foreign\",\"content\":\"not this session\"}}}}\n{END}\n",
            ),
            format!(
                "{START}\n{REPLY}\n{}\n",
                END.replace("native-id", "other-id")
            ),
        ] {
            assert!(parse_reply(stream.as_bytes()).is_err());
        }
    }

    #[test]
    fn reports_structured_failure_without_diagnostic_payload() {
        for (kind, message) in [
            ("authentication", "Copilot authentication unavailable"),
            ("quota", "Copilot quota exhausted"),
            ("rate_limit", "Copilot rate limited"),
            ("unknown", "Copilot reported a session error"),
        ] {
            let error = serde_json::json!({
                "type": "session.error",
                "data": {"errorType": kind, "message": "private-canary"}
            });
            let stream = format!("{START}\n{REPLY}\n{error}\n{END}\n");
            assert_eq!(
                parse_reply(stream.as_bytes()).unwrap_err().to_string(),
                message
            );
        }
        let blocked = r#"{"type":"result","sessionId":"native-id","exitCode":0,"outcome":"blocked","blocker":{"message":"private-canary"}}"#;
        let stream = format!("{START}\n{REPLY}\n{blocked}\n");
        assert_eq!(
            parse_reply(stream.as_bytes()).unwrap_err().to_string(),
            "Copilot reported a blocked result"
        );
        assert!(read_auth_failure(
            &b"Error: No authentication information found.\r\n"[..]
        ));
        assert!(!read_auth_failure(
            &b"private: Error: No authentication information found.\n"[..]
        ));
    }
}
