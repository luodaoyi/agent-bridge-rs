use anyhow::{Context, Result, bail};
use serde::Deserialize;

#[derive(Deserialize)]
struct Reply {
    #[serde(rename = "type")]
    kind: String,
    subtype: String,
    is_error: bool,
    result: String,
    session_id: String,
    error: Option<serde_json::Value>,
}

pub(super) fn parse_reply(stdout: &[u8]) -> Result<String> {
    let reply: Reply =
        serde_json::from_slice(stdout).context("invalid Cursor Agent result envelope")?;
    if reply.kind != "result"
        || reply.subtype != "success"
        || reply.is_error
        || reply.error.is_some()
        || reply.session_id.trim().is_empty()
        || reply.result.trim().is_empty()
    {
        bail!("Cursor Agent did not produce a complete successful result");
    }
    Ok(reply.result)
}

#[cfg(test)]
mod tests {
    use super::*;

    const GOOD: &str = r#"{"type":"result","subtype":"success","is_error":false,"result":"answer 中","session_id":"fixture-native-id"}"#;

    #[test]
    fn only_accepts_one_complete_typed_result_with_its_session() {
        assert_eq!(parse_reply(GOOD.as_bytes()).unwrap(), "answer 中");
        for bad in [
            GOOD.replace("\"result\",", "\"assistant\","),
            GOOD.replace("\"success\"", "\"permission_waiting\""),
            GOOD.replace("false", "true"),
            GOOD.replace("fixture-native-id", ""),
            GOOD.replace("answer 中", ""),
            GOOD.replace("\"is_error\":false,", ""),
            format!("{GOOD}\n{GOOD}"),
            format!(
                "{}{}",
                GOOD.trim_end_matches('}'),
                r#","error":{"type":"auth"}}"#
            ),
        ] {
            assert!(parse_reply(bad.as_bytes()).is_err(), "{bad}");
        }
    }
}
