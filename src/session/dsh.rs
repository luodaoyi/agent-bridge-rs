use anyhow::{Context, Result, bail};
use serde::Deserialize;

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Event<'a> {
    #[serde(rename = "type")]
    kind: &'a str,
    session_id: Option<&'a str>,
    phase: Option<&'a str>,
    #[serde(borrow)]
    reason: Option<Reason<'a>>,
    text: Option<String>,
}

#[derive(Deserialize)]
struct Reason<'a> {
    kind: &'a str,
}

pub(super) fn parse_reply(stdout: &[u8]) -> Result<String> {
    if !stdout.ends_with(b"\n") {
        bail!("DSH did not return a complete JSONL event stream");
    }
    let text = std::str::from_utf8(stdout).context("DSH output was not valid UTF-8")?;
    let mut session = None;
    let mut reply = None;
    for line in text.lines() {
        if reply.is_some() {
            bail!("DSH emitted an event after final");
        }
        let event: Event<'_> = serde_json::from_str(line).context("invalid DSH JSONL event")?;
        if event.kind == "error" {
            bail!("DSH reported an error; no report was published");
        }
        if event.kind == "session" {
            let id = event
                .session_id
                .filter(|id| !id.trim().is_empty())
                .context("DSH session event has no sessionId")?;
            if session.is_some_and(|previous| previous != id) {
                bail!("DSH sessionId changed within this invocation");
            }
            session = Some(id);
            continue;
        }
        let id = session.context("DSH requires a session event before other events")?;
        if event.session_id.is_some_and(|value| value != id) {
            bail!("DSH event sessionId did not match this invocation");
        }
        let completed = event
            .reason
            .is_some_and(|reason| reason.kind == "completed");
        match event.kind {
            "status" if event.phase == Some("turn_end") && !completed => {
                bail!("DSH turn did not complete");
            }
            "final" => {
                if event.session_id != Some(id) || !completed {
                    bail!("DSH final did not identify a completed session");
                }
                let text = event
                    .text
                    .filter(|value| !value.trim().is_empty())
                    .context("DSH final response was empty")?;
                reply = Some(text);
            }
            "status" | "text" | "thinking" | "reasoning" | "tool_call" | "tool_result" => {}
            other => bail!("unknown DSH event type: {other}"),
        }
    }
    reply.context("DSH did not return a final event")
}

#[cfg(test)]
mod tests {
    use super::parse_reply;
    use serde_json::{Value, json};

    fn stream(events: &[Value]) -> Vec<u8> {
        events
            .iter()
            .map(|event| format!("{event}\n"))
            .collect::<String>()
            .into_bytes()
    }

    fn session() -> Value {
        json!({"type":"session","sessionId":"fixture-session"})
    }

    fn final_reply() -> Value {
        json!({"type":"final","sessionId":"fixture-session","reason":{"kind":"completed"},"text":"PONG"})
    }

    #[test]
    fn dsh_pong_and_tool_events_publish_only_final_text() {
        assert_eq!(
            parse_reply(&stream(&[session(), final_reply()])).unwrap(),
            "PONG"
        );
        let events = [
            session(),
            json!({"type":"status","phase":"turn_start"}),
            json!({"type":"thinking","text":"thinking"}),
            json!({"type":"reasoning","text":"reasoning"}),
            json!({"type":"text","text":"intermediate commentary"}),
            json!({"type":"tool_call","id":"read-1","name":"read","arguments":{"path":"sample.txt"}}),
            json!({"type":"tool_result","id":"read-1","text":"sample 中文\n"}),
            json!({"type":"status","phase":"turn_end","reason":{"kind":"completed"}}),
            json!({"type":"final","sessionId":"fixture-session","reason":{"kind":"completed"},"text":"sample 中文\n"}),
        ];
        assert_eq!(parse_reply(&stream(&events)).unwrap(), "sample 中文\n");
    }

    #[test]
    fn dsh_rejects_incomplete_invalid_or_unsourced_streams() {
        let good = stream(&[session(), final_reply()]);
        assert!(parse_reply(&good[..good.len() - 1]).is_err());
        assert!(parse_reply(b"\xff\n").is_err());
        assert!(parse_reply(b"not json\n").is_err());
        assert!(parse_reply(b"").is_err());
        let mut wrong_final = final_reply();
        wrong_final["sessionId"] = json!("another");
        let mut missing_final_id = final_reply();
        missing_final_id
            .as_object_mut()
            .unwrap()
            .remove("sessionId");
        for events in [
            vec![final_reply()],
            vec![session()],
            vec![json!({"type":"session","sessionId":"  "}), final_reply()],
            vec![json!({"type":"session"}), final_reply()],
            vec![
                session(),
                json!({"type":"session","sessionId":"another"}),
                final_reply(),
            ],
            vec![session(), wrong_final],
            vec![session(), missing_final_id],
            vec![
                session(),
                json!({"type":"text","sessionId":"another"}),
                final_reply(),
            ],
            vec![
                session(),
                json!({"type":"error","message":"failure"}),
                final_reply(),
            ],
            vec![session(), json!({"type":"unknown"}), final_reply()],
            vec![
                json!({"type":"text","text":"too early"}),
                session(),
                final_reply(),
            ],
            vec![session(), final_reply(), final_reply()],
            vec![session(), final_reply(), json!({"type":"status"})],
            vec![session(), final_reply(), session()],
        ] {
            assert!(parse_reply(&stream(&events)).is_err(), "{events:?}");
        }
        let mut trailing = good;
        trailing.push(b'\n');
        assert!(parse_reply(&trailing).is_err());
    }

    #[test]
    fn dsh_rejects_unsuccessful_turns_and_empty_final_text() {
        for reason in [
            json!({"kind":"cancelled"}),
            json!({"kind":"error"}),
            Value::Null,
        ] {
            for kind in ["status", "final"] {
                let event = json!({"type":kind,"phase":"turn_end","sessionId":"fixture-session","reason":reason,"text":"partial"});
                let mut events = vec![session(), event];
                if kind == "status" {
                    events.push(final_reply());
                }
                assert!(parse_reply(&stream(&events)).is_err());
            }
        }
        for value in [Value::Null, json!(""), json!(" \t\n")] {
            let mut event = final_reply();
            event["text"] = value;
            assert!(parse_reply(&stream(&[session(), event])).is_err());
        }
    }
}
