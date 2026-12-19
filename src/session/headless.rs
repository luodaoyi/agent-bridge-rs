use std::{
    ffi::OsString,
    io::{Read, Write},
    path::Path,
    process::Stdio,
};

use anyhow::{Context, Result, bail};
use portable_pty::CommandBuilder;
use serde::Deserialize;

use super::WorkerKind;

const MAX_REPLY_BYTES: u64 = 4 * 1024 * 1024;

#[derive(Deserialize)]
struct AgYReply {
    conversation_id: String,
    status: String,
    response: String,
}

fn parse_agy_reply(stdout: &[u8]) -> Result<String> {
    let reply: AgYReply = serde_json::from_slice(stdout).context("invalid AGY result envelope")?;
    if reply.status != "SUCCESS"
        || reply.conversation_id.trim().is_empty()
        || reply.response.trim().is_empty()
    {
        bail!("AGY did not return a complete response");
    }
    Ok(reply.response)
}

#[derive(Deserialize)]
struct GeminiReply {
    response: String,
    #[serde(rename = "stats")]
    _stats: serde_json::Map<String, serde_json::Value>,
    error: Option<serde_json::Value>,
}

fn parse_gemini_reply(stdout: &[u8]) -> Result<String> {
    let reply: GeminiReply =
        serde_json::from_slice(stdout).context("invalid Gemini result envelope")?;
    if reply.error.is_some() || reply.response.trim().is_empty() {
        bail!("Gemini did not return a complete response");
    }
    Ok(reply.response)
}

pub(super) fn wrap(config: &super::LaunchConfig) -> Result<CommandBuilder> {
    let dir = config
        .pi_turns_dir
        .as_deref()
        .context("missing result directory")?;
    let prompt = config
        .prompt
        .as_deref()
        .context("missing headless prompt")?;
    let launch = config
        .launch
        .as_ref()
        .context("missing headless launch plan")?;
    let mut command = CommandBuilder::new(std::env::current_exe()?);
    command.cwd(config.cwd.as_os_str());
    match config.worker {
        WorkerKind::Agy => command.arg("__agy-headless"),
        WorkerKind::Gemini => command.arg("__gemini-headless"),
        _ => bail!("{} is not a headless worker", config.worker),
    }
    command.arg(dir.as_os_str());
    command.arg(&config.bin);
    if config.worker == WorkerKind::Agy {
        command.args(crate::worker::agy_launch_args(prompt, launch));
    } else {
        if let Some(model) = launch.model() {
            command.arg(format!("--model={model}"));
        }
        command.arg("--output-format=json");
        command.arg(format!("--prompt={prompt}"));
    }
    crate::worker::strip_parent_host_env(&mut command);
    Ok(command)
}

pub(crate) fn run(worker: WorkerKind, mut args: impl Iterator<Item = OsString>) -> Result<()> {
    let dir = args.next().context("missing result directory")?;
    let program = args.next().context("missing headless executable")?;
    let (mut command, parse) = match worker {
        WorkerKind::Agy => (
            crate::worker::build_probe_command(&program),
            parse_agy_reply as fn(&[u8]) -> Result<String>,
        ),
        WorkerKind::Gemini => (
            crate::worker::build_gemini_command(&program)?,
            parse_gemini_reply as fn(&[u8]) -> Result<String>,
        ),
        _ => bail!("{worker} is not a headless worker"),
    };
    command
        .args(args)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(if worker == WorkerKind::Gemini {
            // Provider diagnostics can include raw error details; expose only
            // this wrapper's fixed errors through the Bridge transcript.
            Stdio::null()
        } else {
            Stdio::inherit()
        });
    let mut child = command
        .spawn()
        .with_context(|| format!("could not start {worker}"))?;
    let mut stdout = Vec::new();
    let read = child
        .stdout
        .take()
        .context("headless stdout pipe is unavailable")?
        .take(MAX_REPLY_BYTES + 1)
        .read_to_end(&mut stdout);
    if read.is_err() || stdout.len() as u64 > MAX_REPLY_BYTES {
        let _ = child.kill();
        let _ = child.wait();
        bail!("{worker} response could not be read within the output limit");
    }
    if !child
        .wait()
        .with_context(|| format!("could not wait for {worker}"))?
        .success()
    {
        bail!("{worker} exited unsuccessfully; no report was published");
    }
    let response = parse(&stdout)?;
    let dir = Path::new(&dir);
    let mut file = tempfile::NamedTempFile::new_in(dir)?;
    file.write_all(response.as_bytes())?;
    file.persist_noclobber(dir.join("turn-1.txt"))?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn agy_reply_requires_one_complete_sourced_object() {
        let reply = parse_agy_reply(
            r#"{"conversation_id":"actual-id","status":"SUCCESS","response":"测试结果","metadata":{}}"#
                .as_bytes(),
        )
        .unwrap();
        assert_eq!(reply, "测试结果");
        for bad in [
            r#"{"conversation_id":"","status":"SUCCESS","response":"missing source"}"#,
            r#"{"conversation_id":"id","status":"ERROR","response":"partial"}"#,
            r#"{"conversation_id":"id","status":"SUCCESS","response":""}"#,
            r#"{"conversation_id":"id","status":"SUCCESS","response":"first"} {}"#,
        ] {
            assert!(parse_agy_reply(bad.as_bytes()).is_err());
        }
    }
    #[test]
    fn gemini_requires_a_single_success_envelope() {
        let reply = parse_gemini_reply(br#"{"response":"complete result","stats":{}}"#).unwrap();
        assert_eq!(reply, "complete result");
        for bad in [
            "Please sign in",
            r#"{"error":{"code":429,"message":"quota exceeded"}}"#,
            r#"{"response":"must not publish","stats":{},"error":{"code":429}}"#,
            r#"{"response":"missing stats"}"#,
            r#"{"response":" ","stats":{}}"#,
            r#"{"response":"first","stats":{}} {}"#,
            r#"{"conversation_id":"agy","status":"SUCCESS","response":"not Gemini"}"#,
        ] {
            assert!(parse_gemini_reply(bad.as_bytes()).is_err(), "{bad}");
        }
    }
}
