use std::{
    ffi::{OsStr, OsString},
    io::{Read, Seek, Write},
    path::Path,
    process::Stdio,
};

use anyhow::{Context, Result, bail};
use serde_json::Value;

const MAX_REPLY_BYTES: u64 = 4 * 1024 * 1024;
const INCOMPLETE: &str = "Qwen Code did not return a complete successful result";

pub(super) fn run(
    dir: &Path,
    executable: &OsStr,
    session_id: &OsStr,
    model: Option<OsString>,
) -> Result<String> {
    let session_id = session_id
        .to_str()
        .filter(|id| !id.is_empty())
        .context("missing Qwen Code native session ID")?;
    let prompt_path = dir.join("qwen-input.txt");
    let prompt = std::fs::read(&prompt_path).context("could not read Qwen Code input")?;
    std::fs::remove_file(prompt_path).context("could not remove Qwen Code input")?;
    // Feed a finite file as stdin: no asynchronous request channel that
    // could grant a permission, accept another prompt, or deadlock on pipes.
    let mut input = tempfile::tempfile_in(dir)?;
    input.write_all(&prompt)?;
    input.rewind()?;
    let mut command = crate::worker::qwen::build_command(executable)?;
    command
        .args([
            "--input-format",
            "text",
            "--output-format",
            "stream-json",
            "--approval-mode",
            "plan",
            "--session-id",
            session_id,
        ])
        .stdin(Stdio::from(input))
        .stdout(Stdio::piped())
        .stderr(Stdio::null());
    if let Some(model) = model {
        command.arg("--model").arg(model);
    }
    let mut child = command.spawn().context("could not start Qwen Code")?;
    let mut output = Vec::new();
    let read = child
        .stdout
        .take()
        .context("Qwen Code stdout is unavailable")?
        .take(MAX_REPLY_BYTES + 1)
        .read_to_end(&mut output);
    if read.is_err() || output.len() as u64 > MAX_REPLY_BYTES {
        let _ = child.kill();
        let _ = child.wait();
        bail!("Qwen Code did not produce output within the output budget");
    }
    if !child
        .wait()
        .context("could not wait for Qwen Code")?
        .success()
    {
        bail!("Qwen Code exited unsuccessfully; no report was published");
    }
    parse_reply(&output, session_id)
}

fn parse_reply(output: &[u8], expected_session: &str) -> Result<String> {
    let output = std::str::from_utf8(output).context("invalid Qwen Code JSONL encoding")?;
    if !output.ends_with('\n') {
        bail!(INCOMPLETE);
    }
    let mut initialized = false;
    let mut result = None;
    for line in output.lines().filter(|line| !line.trim().is_empty()) {
        let frame: Value = serde_json::from_str(line).context("invalid Qwen Code JSONL event")?;
        if result.is_some() || frame["session_id"].as_str() != Some(expected_session) {
            bail!("Qwen Code returned a foreign or out-of-order event");
        }
        match frame["type"].as_str() {
            Some("system") if frame["subtype"] == "init" => {
                if initialized
                    || frame["permission_mode"] != "plan"
                    || frame["qwen_code_version"]
                        .as_str()
                        .and_then(crate::worker::qwen::reported_version)
                        .is_none()
                {
                    bail!("Qwen Code did not confirm the expected version and Plan mode");
                }
                initialized = true;
            }
            _ if !initialized => bail!("Qwen Code did not initialize the owned session"),
            Some("result") => {
                if frame["subtype"] != "success"
                    || frame["is_error"].as_bool() != Some(false)
                    || frame["terminal_reason"] != "completed"
                    || !frame["error"].is_null()
                {
                    bail!(INCOMPLETE);
                }
                if !frame["permission_denials"]
                    .as_array()
                    .is_some_and(Vec::is_empty)
                {
                    bail!("Qwen Code did not confirm a result without permission denials");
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

    const INIT: &str = r#"{"type":"system","subtype":"init","session_id":"owned","permission_mode":"plan","qwen_code_version":"0.30.6"}"#;
    const DONE: &str = r#"{"type":"result","subtype":"success","session_id":"owned","is_error":false,"terminal_reason":"completed","permission_denials":[],"result":"中文\n答复"}"#;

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
            format!("{}\n{DONE}\n", INIT.replace("plan", "yolo")),
            format!("{INIT}\n{}\n", DONE.replace("completed", "max_tokens")),
            format!("{INIT}\n{}\n", DONE.replace("[]", "[{}]")),
        ] {
            assert!(parse_reply(stream.as_bytes(), "owned").is_err(), "{stream}");
        }
    }
}
