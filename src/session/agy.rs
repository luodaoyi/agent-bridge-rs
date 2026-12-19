use std::{
    ffi::OsString,
    io::{Read, Write},
    path::Path,
    process::Stdio,
};

use anyhow::{Context, Result, bail};
use portable_pty::CommandBuilder;
use serde::Deserialize;

use crate::protocol::WorkerKind;

const MAX_REPLY_BYTES: u64 = 4 * 1024 * 1024;

#[derive(Deserialize)]
struct AgYReply {
    conversation_id: String,
    status: String,
    response: String,
}

fn parse_reply(stdout: &[u8]) -> Result<AgYReply> {
    let reply: AgYReply = serde_json::from_slice(stdout).context("invalid AGY result envelope")?;
    if reply.status != "SUCCESS"
        || reply.conversation_id.trim().is_empty()
        || reply.response.trim().is_empty()
    {
        bail!("AGY did not return a complete response");
    }
    Ok(reply)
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
        .context("missing AGY result directory")?;
    let prompt = config.prompt.as_deref().context("missing AGY prompt")?;
    let launch = config.launch.as_ref().context("missing AGY launch plan")?;
    let mut command = CommandBuilder::new(std::env::current_exe()?);
    command.cwd(config.cwd.as_os_str());
    command.arg(match config.worker {
        WorkerKind::Agy => "__agy-headless",
        WorkerKind::OpenCode => "__opencode-headless",
        WorkerKind::Gemini => "__gemini-headless",
        WorkerKind::CursorAgent => "__cursor-agent-headless",
        WorkerKind::Copilot => "__copilot-headless",
        _ => bail!("worker does not use the headless launch path"),
    });
    command.arg(dir.as_os_str());
    command.arg(&config.bin);
    match config.worker {
        WorkerKind::OpenCode => command.args(crate::worker::opencode::launch_args(prompt, launch)),
        WorkerKind::CursorAgent => {
            command.args(crate::worker::cursor_agent::launch_args(prompt, launch))
        }
        WorkerKind::Gemini => {
            if let Some(model) = launch.model() {
                command.arg(format!("--model={model}"));
            }
            command.arg("--output-format=json");
            command.arg(format!("--prompt={prompt}"));
        }
        WorkerKind::Agy => command.args(crate::worker::agy_launch_args(prompt, launch)),
        WorkerKind::Copilot => command.args(crate::worker::copilot::launch_args(prompt, launch)),
        _ => bail!("worker does not use the headless launch path"),
    }
    crate::worker::strip_parent_host_env(&mut command);
    Ok(command)
}

pub(crate) fn run(worker: WorkerKind, mut args: impl Iterator<Item = OsString>) -> Result<()> {
    let dir = args.next().context("missing AGY result directory")?;
    let program = args.next().context("missing AGY executable")?;
    let mut command = match worker {
        WorkerKind::OpenCode => crate::worker::opencode::build_command(program.as_os_str())?,
        WorkerKind::Gemini => crate::worker::build_gemini_command(&program)?,
        WorkerKind::CursorAgent => crate::worker::cursor_agent::build_command(program.as_os_str())?,
        WorkerKind::Copilot => crate::worker::copilot::build_command(program.as_os_str())?,
        WorkerKind::Agy => crate::worker::build_probe_command(program.as_os_str()),
        _ => bail!("worker does not use the headless launch path"),
    };
    command
        .args(args)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(match worker {
            WorkerKind::Agy => Stdio::inherit(),
            // Only a fixed auth diagnostic can cross the Bridge for Copilot.
            WorkerKind::Copilot => Stdio::piped(),
            _ => Stdio::null(),
        });
    let mut child = command
        .spawn()
        .with_context(|| format!("could not start {worker}"))?;
    let auth_failure = child
        .stderr
        .take()
        .map(|stderr| std::thread::spawn(move || super::copilot::read_auth_failure(stderr)));
    let mut stdout = Vec::new();
    let read = child
        .stdout
        .take()
        .context("headless worker stdout pipe is unavailable")?
        .take(MAX_REPLY_BYTES + 1)
        .read_to_end(&mut stdout);
    if read.is_err() || stdout.len() as u64 > MAX_REPLY_BYTES {
        let _ = child.kill();
        let _ = child.wait();
        bail!("{worker} response could not be read within the output limit");
    }
    let status = child
        .wait()
        .with_context(|| format!("could not wait for {worker}"))?;
    if worker != WorkerKind::Copilot && !status.success() {
        bail!("{worker} exited unsuccessfully; no report was published");
    }
    let response = match worker {
        WorkerKind::Agy => parse_reply(&stdout)?.response,
        WorkerKind::OpenCode => super::opencode::parse_reply(&stdout)?,
        WorkerKind::Gemini => parse_gemini_reply(&stdout)?,
        WorkerKind::CursorAgent => super::cursor_agent::parse_reply(&stdout)?,
        WorkerKind::Copilot => {
            if auth_failure.is_some_and(|reader| reader.join().unwrap_or(false)) {
                bail!("Copilot authentication unavailable");
            }
            let reply = super::copilot::parse_reply(&stdout)?;
            if !status.success() {
                bail!("Copilot exited unsuccessfully; no report was published");
            }
            reply
        }
        _ => bail!("worker does not use the headless launch path"),
    };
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
        let reply = parse_reply(
            r#"{"conversation_id":"actual-id","status":"SUCCESS","response":"测试结果","metadata":{}}"#
                .as_bytes(),
        )
        .unwrap();
        assert_eq!(reply.response, "测试结果");
        for bad in [
            r#"{"conversation_id":"","status":"SUCCESS","response":"missing source"}"#,
            r#"{"conversation_id":"id","status":"ERROR","response":"partial"}"#,
            r#"{"conversation_id":"id","status":"SUCCESS","response":""}"#,
            r#"{"conversation_id":"id","status":"SUCCESS","response":"first"} {}"#,
        ] {
            assert!(parse_reply(bad.as_bytes()).is_err());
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
