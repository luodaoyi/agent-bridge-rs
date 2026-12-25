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
        .context("missing headless result directory")?;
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
    command.arg(match config.worker {
        WorkerKind::OpenCode => "__opencode-headless",
        WorkerKind::Agy => "__agy-headless",
        WorkerKind::Dsh => "__dsh-headless",
        _ => bail!("worker does not use the headless launch path"),
    });
    command.arg(dir.as_os_str());
    command.arg(&config.bin);
    match config.worker {
        WorkerKind::OpenCode => command.args(crate::worker::opencode::launch_args(prompt, launch)),
        WorkerKind::Agy => command.args(crate::worker::agy_launch_args(prompt, launch)),
        WorkerKind::Dsh => command.arg(prompt),
        _ => bail!("worker does not use the headless launch path"),
    }
    crate::worker::strip_parent_host_env(&mut command);
    Ok(command)
}

pub(crate) fn run(worker: WorkerKind, mut args: impl Iterator<Item = OsString>) -> Result<()> {
    let dir = args.next().context("missing headless result directory")?;
    let program = args.next().context("missing headless executable")?;
    let mut command = match worker {
        WorkerKind::OpenCode => crate::worker::opencode::build_command(program.as_os_str())?,
        WorkerKind::Dsh => crate::worker::dsh::build_command(program.as_os_str())?,
        WorkerKind::Agy => crate::worker::build_probe_command(program.as_os_str()),
        _ => bail!("worker does not use the headless launch path"),
    };
    let prompt = if worker == WorkerKind::Dsh {
        let prompt = args.next().context("missing DSH prompt")?;
        if args.next().is_some() {
            bail!("unexpected DSH launch arguments");
        }
        command.args(crate::worker::dsh::launch_args());
        Some(
            prompt
                .into_string()
                .map_err(|_| anyhow::anyhow!("DSH prompt is not UTF-8"))?,
        )
    } else {
        command.args(args);
        None
    };
    command
        .stdin(if prompt.is_some() {
            Stdio::piped()
        } else {
            Stdio::null()
        })
        .stdout(Stdio::piped())
        .stderr(if worker == WorkerKind::Agy {
            Stdio::inherit()
        } else {
            Stdio::null()
        });
    let mut child = command
        .spawn()
        .with_context(|| format!("could not start {worker}"))?;
    // Drain stdout while delivering stdin: either pipe can exceed its capacity.
    let writer = if let Some(prompt) = prompt {
        let mut stdin = child
            .stdin
            .take()
            .context("DSH stdin pipe is unavailable")?;
        match std::thread::Builder::new()
            .name("dsh-stdin".into())
            .spawn(move || stdin.write_all(prompt.as_bytes()))
        {
            Ok(writer) => Some(writer),
            Err(error) => {
                let _ = child.kill();
                let _ = child.wait();
                return Err(error).context("could not start DSH stdin writer");
            }
        }
    } else {
        None
    };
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
        if let Some(writer) = writer {
            let _ = writer.join();
        }
        bail!("{worker} response could not be read within the output limit");
    }
    if !child
        .wait()
        .with_context(|| format!("could not wait for {worker}"))?
        .success()
    {
        bail!("{worker} exited unsuccessfully; no report was published");
    }
    if let Some(writer) = writer {
        writer
            .join()
            .map_err(|_| anyhow::anyhow!("DSH stdin writer panicked"))?
            .context("could not deliver DSH prompt")?;
    }
    let response = match worker {
        WorkerKind::OpenCode => super::opencode::parse_reply(&stdout)?,
        WorkerKind::Agy => parse_reply(&stdout)?.response,
        WorkerKind::Dsh => super::dsh::parse_reply(&stdout)?,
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
