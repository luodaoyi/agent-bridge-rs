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
        WorkerKind::Copilot => "__copilot-headless",
        _ => bail!("worker does not use the headless launch path"),
    });
    command.arg(dir.as_os_str());
    command.arg(&config.bin);
    command.args(if config.worker == WorkerKind::Copilot {
        crate::worker::copilot::launch_args(prompt, launch)
    } else {
        crate::worker::agy_launch_args(prompt, launch)
    });
    crate::worker::strip_parent_host_env(&mut command);
    Ok(command)
}

pub(crate) fn run(worker: WorkerKind, mut args: impl Iterator<Item = OsString>) -> Result<()> {
    let dir = args.next().context("missing AGY result directory")?;
    let program = args.next().context("missing AGY executable")?;
    let mut command = if worker == WorkerKind::Copilot {
        crate::worker::copilot::build_command(program.as_os_str())?
    } else {
        crate::worker::build_probe_command(program.as_os_str())
    };
    command
        .args(args)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(if worker == WorkerKind::Copilot {
            // Parse only fixed-category diagnostics; don't forward vendor stderr.
            Stdio::piped()
        } else {
            Stdio::inherit()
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
    let response = match worker {
        WorkerKind::Agy if status.success() => parse_reply(&stdout)?.response,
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
        WorkerKind::Agy => bail!("AGY exited unsuccessfully; no report was published"),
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
}
