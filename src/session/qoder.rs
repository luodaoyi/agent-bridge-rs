use std::{
    ffi::{OsStr, OsString},
    io::{Read, Seek, Write},
    path::Path,
    process::Stdio,
};

use anyhow::{Context, Result, bail};
use serde_json::Value;

const MAX_REPLY_BYTES: u64 = 4 * 1024 * 1024;
const INCOMPLETE: &str = "Qoder CLI did not return a complete successful result";

pub(super) fn run(
    dir: &Path,
    executable: &OsStr,
    session_id: &OsStr,
    model: Option<OsString>,
) -> Result<String> {
    let session_id = session_id
        .to_str()
        .filter(|id| !id.is_empty())
        .context("missing Qoder CLI native session ID")?;
    let prompt_path = dir.join("qoder-input.txt");
    let prompt = std::fs::read(&prompt_path).context("could not read Qoder CLI input")?;
    std::fs::remove_file(prompt_path).context("could not remove Qoder CLI input")?;
    // Feed a finite file as stdin: no asynchronous request channel that
    // could grant a permission, accept another prompt, or deadlock on pipes.
    let mut input = tempfile::tempfile_in(dir)?;
    input.write_all(&prompt)?;
    input.rewind()?;
    let mut command = crate::worker::qoder::build_command(executable)?;
    command
        .args([
            "--print",
            "--input-format",
            "text",
            "--output-format",
            "stream-json",
            "--permission-mode",
            "dont_ask",
            "--strict-mcp-config",
            "--setting-sources",
            "",
            "--no-session-persistence",
            "--session-id",
            session_id,
        ])
        .stdin(Stdio::from(input))
        .stdout(Stdio::piped())
        .stderr(Stdio::null());
    if let Some(model) = model {
        command.arg("--model").arg(model);
    }
    let mut child = command.spawn().context("could not start Qoder CLI")?;
    let mut output = Vec::new();
    let read = child
        .stdout
        .take()
        .context("Qoder CLI stdout is unavailable")?
        .take(MAX_REPLY_BYTES + 1)
        .read_to_end(&mut output);
    if read.is_err() || output.len() as u64 > MAX_REPLY_BYTES {
        let _ = child.kill();
        let _ = child.wait();
        bail!("Qoder CLI did not produce output within the output budget");
    }
    if !child
        .wait()
        .context("could not wait for Qoder CLI")?
        .success()
    {
        bail!("Qoder CLI exited unsuccessfully; no report was published");
    }
    parse_reply(&output, session_id)
}

fn parse_reply(output: &[u8], expected_session: &str) -> Result<String> {
    let output = std::str::from_utf8(output).context("invalid Qoder CLI JSONL encoding")?;
    if !output.ends_with('\n') {
        bail!(INCOMPLETE);
    }
    let mut initialized = false;
    let mut result = None;
    for line in output.lines().filter(|line| !line.trim().is_empty()) {
        let frame: Value = serde_json::from_str(line).context("invalid Qoder CLI JSONL event")?;
        if result.is_some() || frame["session_id"].as_str() != Some(expected_session) {
            bail!("Qoder CLI returned a foreign or out-of-order event");
        }
        match frame["type"].as_str() {
            Some("system") if frame["subtype"] == "init" => {
                if initialized
                    || frame["permissionMode"] != "dontAsk"
                    || frame["qodercli_version"]
                        .as_str()
                        .and_then(crate::worker::qoder::reported_version)
                        .is_none()
                {
                    bail!("Qoder CLI did not confirm the expected version and permission mode");
                }
                initialized = true;
            }
            _ if !initialized => bail!("Qoder CLI did not initialize the owned session"),
            Some("system") if frame["subtype"] == "error" => bail!(INCOMPLETE),
            Some("result") => {
                if frame["subtype"] != "success"
                    || frame["is_error"].as_bool() != Some(false)
                    || frame["stop_reason"] != "end_turn"
                    || !frame["terminal_reason"].is_null()
                    || !frame["error_code"].is_null()
                    || !frame["error"].is_null()
                {
                    bail!(INCOMPLETE);
                }
                if !frame["permission_denials"]
                    .as_array()
                    .is_some_and(Vec::is_empty)
                {
                    bail!("Qoder CLI did not confirm a result without permission denials");
                }
                result = Some(
                    frame["result"]
                        .as_str()
                        .filter(|text| !text.trim().is_empty())
                        .context(INCOMPLETE)?
                        .to_owned(),
                );
            }
            Some("control_request" | "control_response" | "error") | None => bail!(INCOMPLETE),
            _ => {}
        }
    }
    result.context(INCOMPLETE)
}

#[cfg(test)]
mod tests {
    use super::*;

    const INIT: &str = r#"{"type":"system","subtype":"init","session_id":"owned","permissionMode":"dontAsk","qodercli_version":"1.2.1"}"#;
    const DONE: &str = r#"{"type":"result","subtype":"success","session_id":"owned","is_error":false,"stop_reason":"end_turn","permission_denials":[],"result":"中文\n答复"}"#;

    #[test]
    fn requires_owned_initialization_and_a_complete_terminal_not_an_interim_message() {
        let event = r#"{"type":"assistant","session_id":"owned","message":{"content":[{"type":"text","text":"old"}]}}"#;
        assert_eq!(
            parse_reply(format!("{INIT}\n{event}\n{DONE}\n").as_bytes(), "owned").unwrap(),
            "中文\n答复"
        );
        for stream in [
            format!("{INIT}\n{event}\n"),
            format!("{INIT}\n{DONE}"),
            format!("{INIT}\n{DONE}\n{event}\n"),
            format!("{INIT}\n{}\n{DONE}\n", event.replace("owned", "foreign")),
            format!("{}\n{DONE}\n", INIT.replace("dontAsk", "bypassPermissions")),
            format!("{INIT}\n{}\n", DONE.replace("end_turn", "max_tokens")),
            format!(
                "{INIT}\n{}\n",
                DONE.replace(
                    "\"result\":\"中文",
                    "\"terminal_reason\":\"hook_stopped\",\"result\":\"中文"
                )
            ),
            format!("{INIT}\n{}\n", DONE.replace("[]", "[{}]")),
        ] {
            assert!(parse_reply(stream.as_bytes(), "owned").is_err(), "{stream}");
        }
    }
}
