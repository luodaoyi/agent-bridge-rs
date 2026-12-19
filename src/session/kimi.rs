use std::{
    ffi::{OsStr, OsString},
    io::{BufRead, BufReader, Read, Write},
    path::Path,
    process::Stdio,
};

use anyhow::{Context, Result, bail};
use serde_json::{Value, json};

const MAX_ACP_BYTES: usize = 4 * 1024 * 1024;

pub(super) fn run(dir: &Path, binary: &OsStr, model: Option<OsString>) -> Result<String> {
    let input = dir.join("kimi-input.txt");
    let prompt = std::fs::read_to_string(&input).context("could not read Kimi task input")?;
    if prompt.trim_start().starts_with('/') {
        bail!("Kimi ACP rejects slash-command prompts");
    }
    std::fs::remove_file(input).context("could not remove Kimi task input")?;
    let cwd = std::env::current_dir()?;
    let cwd = cwd
        .to_str()
        .context("Kimi ACP needs a Unicode working directory")?;
    let model = model
        .as_deref()
        .map(|value| value.to_str().context("Kimi ACP needs a Unicode model ID"))
        .transpose()?;
    let mut child = crate::worker::kimi::build_command(binary)?
        .arg("acp")
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .spawn()
        .context("could not start Kimi Code CLI")?;
    let attempt = (|| {
        let mut input = child.stdin.take().context("Kimi ACP stdin unavailable")?;
        let mut output =
            BufReader::new(child.stdout.take().context("Kimi ACP stdout unavailable")?);
        let mut acp = Acp {
            input: &mut input,
            output: &mut output,
            remaining: MAX_ACP_BYTES,
        };
        let answer = acp.one_prompt(cwd, &prompt, model)?;
        let remaining = acp.remaining;
        drop(input);
        // Drain shutdown notifications without using them as prompt output.
        let remaining = remaining as u64;
        if std::io::copy(&mut output.take(remaining + 1), &mut std::io::sink())? > remaining {
            bail!("Kimi ACP exceeded the output budget");
        }
        if !child
            .wait()
            .context("could not wait for Kimi Code CLI")?
            .success()
        {
            bail!("Kimi Code CLI exited unsuccessfully; no report was published");
        }
        Ok(answer)
    })();
    if attempt.is_err() {
        let _ = child.kill();
        let _ = child.wait();
    }
    attempt
}

struct Acp<I, O> {
    input: I,
    output: O,
    remaining: usize,
}

impl<I: Write, O: BufRead> Acp<I, O> {
    fn request(
        &mut self,
        id: u64,
        method: &str,
        params: Value,
        mut event: impl FnMut(&Value) -> Result<()>,
    ) -> Result<Value> {
        let request = json!({"jsonrpc": "2.0", "id": id, "method": method, "params": params});
        serde_json::to_writer(&mut self.input, &request)
            .context("could not write Kimi ACP input")?;
        self.input
            .write_all(b"\n")
            .context("could not send Kimi ACP frame")?;
        self.input
            .flush()
            .context("could not flush Kimi ACP input")?;
        let mut line = Vec::new();
        loop {
            line.clear();
            let size = self
                .output
                .by_ref()
                .take((self.remaining + 1) as u64)
                .read_until(b'\n', &mut line)
                .context("could not receive Kimi ACP frame")?;
            if size == 0 || size > self.remaining || !line.ends_with(b"\n") {
                bail!("Kimi ACP ended without a complete response or exceeded the output budget");
            }
            self.remaining -= size;
            let frame: Value = serde_json::from_slice(&line).context("invalid Kimi ACP frame")?;
            if frame["jsonrpc"] != "2.0" {
                bail!("Kimi ACP response has an unexpected protocol");
            }
            if frame.get("method").is_some() {
                event(&frame)?;
                continue;
            }
            if frame["id"].as_u64() != Some(id) {
                bail!("Kimi ACP response does not match the request");
            }
            if !frame["error"].is_null() {
                if frame["error"]["code"].as_i64() == Some(-32000) {
                    bail!("Kimi ACP authentication is unavailable in this environment");
                }
                bail!("Kimi ACP reported a native request error");
            }
            return frame
                .get("result")
                .cloned()
                .context("Kimi ACP response has no result");
        }
    }

    fn one_prompt(&mut self, cwd: &str, prompt: &str, model: Option<&str>) -> Result<String> {
        let init = self.request(
            1,
            "initialize",
            json!({
                "protocolVersion": 1, "clientCapabilities": {"session": {"notices": true}}
            }),
            only_notification,
        )?;
        if init["protocolVersion"].as_u64() != Some(1)
            || init["agentInfo"]["name"].as_str() != Some("Kimi Code CLI")
            || init["agentInfo"]["version"]
                .as_str()
                .and_then(crate::worker::kimi::reported_version)
                .is_none()
        {
            bail!("Kimi Code ACP identity or protocol is unverified");
        }
        let session = self.request(
            2,
            "session/new",
            json!({"cwd": cwd, "mcpServers": []}),
            only_notification,
        )?;
        let session_id = session["sessionId"]
            .as_str()
            .filter(|id| !id.trim().is_empty())
            .context("Kimi ACP did not create a new native session")?;
        let mode = session["modes"]["currentModeId"]
            .as_str()
            .filter(|mode| matches!(*mode, "default" | "plan"))
            .context("Kimi ACP did not report a manual approval mode")?;
        if let Some(model) = model {
            let option =
                model_option(&session).context("Kimi ACP did not advertise a model selector")?;
            if !option["options"].as_array().is_some_and(|options| {
                options
                    .iter()
                    .any(|choice| choice["value"].as_str() == Some(model))
            }) {
                bail!("Kimi ACP does not advertise the requested native model ID");
            }
            let updated = self.request(
                3,
                "session/set_config_option",
                json!({
                    "sessionId": session_id, "configId": "model", "value": model
                }),
                |frame| {
                    only_notification(frame)?;
                    if frame["method"] == "session/update" {
                        let params = &frame["params"];
                        if params["sessionId"].as_str() != Some(session_id) {
                            bail!("Kimi ACP event belongs to a different session");
                        }
                        check_mode_update(mode, &params["update"])?;
                    }
                    Ok(())
                },
            )?;
            if model_option(&updated).and_then(|option| option["currentValue"].as_str())
                != Some(model)
            {
                bail!("Kimi ACP did not confirm the requested model");
            }
        }
        let mut result = PromptResult::default();
        let terminal = self.request(
            4,
            "session/prompt",
            json!({
                "sessionId": session_id,
                "prompt": [{"type": "text", "text": prompt}]
            }),
            |frame| result.observe(session_id, mode, frame),
        )?;
        if terminal["stopReason"].as_str() != Some("end_turn")
            || result.answer.trim().is_empty()
            || result.permission_waiting
        {
            bail!("Kimi ACP did not complete the prompt with an attributable answer");
        }
        self.request(
            5,
            "session/close",
            json!({"sessionId": session_id}),
            only_notification,
        )?;
        Ok(result.answer)
    }
}

fn only_notification(frame: &Value) -> Result<()> {
    if frame.get("id").is_some() {
        bail!("unexpected Kimi ACP interactive request; no approval was granted");
    }
    Ok(())
}

fn model_option(result: &Value) -> Option<&Value> {
    result["configOptions"]
        .as_array()?
        .iter()
        .find(|item| item["id"] == "model" && item["type"] == "select")
}

fn check_mode_update(mode: &str, update: &Value) -> Result<()> {
    if update["sessionUpdate"] == "current_mode_update"
        && update["currentModeId"].as_str() != Some(mode)
    {
        bail!("Kimi ACP approval mode changed during the prompt");
    }
    Ok(())
}

#[derive(Default)]
struct PromptResult {
    message: Option<String>,
    answer: String,
    permission_waiting: bool,
}

impl PromptResult {
    fn observe(&mut self, session: &str, mode: &str, frame: &Value) -> Result<()> {
        let params = &frame["params"];
        match frame["method"].as_str() {
            Some("session/request_permission")
                if params["sessionId"].as_str() == Some(session) && frame.get("id").is_some() =>
            {
                if !self.permission_waiting {
                    eprintln!("Kimi permission waiting; close this session to cancel");
                }
                self.permission_waiting = true;
                // There is no approval UI for this Worker. Never return a grant.
                Ok(())
            }
            Some("session/update") => {
                only_notification(frame)?;
                if params["sessionId"].as_str() != Some(session) {
                    bail!("Kimi ACP event belongs to a different session");
                }
                let update = &params["update"];
                check_mode_update(mode, update)?;
                match update["sessionUpdate"].as_str() {
                    Some("agent_message_chunk") if update["content"]["type"] == "text" => {
                        let text = update["content"]["text"]
                            .as_str()
                            .context("invalid Kimi ACP assistant text")?;
                        let message = update["messageId"].as_str();
                        if message != self.message.as_deref() {
                            self.answer.clear();
                            self.message = message.map(str::to_owned);
                        }
                        self.answer.push_str(text);
                    }
                    _ => {}
                }
                Ok(())
            }
            _ => only_notification(frame),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn captures_only_current_session_and_last_assistant_message() {
        let mut result = PromptResult::default();
        let event = |session, id, text| {
            json!({
                "method": "session/update", "params": {"sessionId": session, "update": {
                    "sessionUpdate": "agent_message_chunk", "messageId": id,
                    "content": {"type": "text", "text": text}
                }}
            })
        };
        result
            .observe("id", "default", &event("id", "first", "intermediate"))
            .unwrap();
        result
            .observe("id", "default", &event("id", "last", "完整"))
            .unwrap();
        result
            .observe("id", "default", &event("id", "last", "\n答复"))
            .unwrap();
        assert_eq!(result.answer, "完整\n答复");
        assert!(
            result
                .observe("id", "default", &event("other", "last", "foreign"))
                .is_err()
        );
    }

    #[test]
    fn response_id_errors_and_unterminated_frames_do_not_succeed() {
        for content in [
            "{\"jsonrpc\":\"2.0\",\"id\":2,\"result\":{}}\n",
            "{\"jsonrpc\":\"2.0\",\"id\":1,\"error\":{\"code\":-32603}}\n",
            "{\"jsonrpc\":\"2.0\",\"id\":1,\"result\":{}}",
        ] {
            let mut acp = Acp {
                input: Vec::new(),
                output: content.as_bytes(),
                remaining: 1024,
            };
            assert!(
                acp.request(1, "initialize", json!({}), only_notification)
                    .is_err()
            );
        }
    }
}
