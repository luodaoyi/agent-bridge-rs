use std::{
    ffi::OsString,
    io::{Read, Write},
    path::Path,
    process::Stdio,
};

use anyhow::{Context, Result, bail};
use portable_pty::CommandBuilder;
use serde::Deserialize;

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

pub(super) fn wrap(
    config: &super::LaunchConfig,
    provider_session_id: &str,
) -> Result<CommandBuilder> {
    let dir = config
        .pi_turns_dir
        .as_deref()
        .context("missing AGY result directory")?;
    let prompt = config.prompt.as_deref().context("missing AGY prompt")?;
    let launch = config.launch.as_ref().context("missing AGY launch plan")?;
    let mut command = CommandBuilder::new(std::env::current_exe()?);
    command.cwd(config.cwd.as_os_str());
    if config.worker == crate::protocol::WorkerKind::Qoder {
        let mut input = tempfile::NamedTempFile::new_in(dir)?;
        input.write_all(prompt.as_bytes())?;
        input.persist_noclobber(dir.join("qoder-input.txt"))?;
        command.arg("__qoder-headless");
        command.arg(dir.as_os_str());
        command.arg(&config.bin);
        command.arg(provider_session_id);
        if let Some(model) = launch.model() {
            command.arg(model);
        }
    } else {
        command.arg("__agy-headless");
        command.arg(dir.as_os_str());
        command.arg(&config.bin);
        command.args(crate::worker::agy_launch_args(prompt, launch));
    }
    crate::worker::strip_parent_host_env(&mut command);
    Ok(command)
}

pub(crate) fn run(
    worker: crate::protocol::WorkerKind,
    mut args: impl Iterator<Item = OsString>,
) -> Result<()> {
    let dir = args.next().context("missing AGY result directory")?;
    let program = args.next().context("missing AGY executable")?;
    let dir = Path::new(&dir);
    let response = if worker == crate::protocol::WorkerKind::Qoder {
        let session = args.next().context("missing Qoder CLI native session ID")?;
        super::qoder::run(dir, &program, &session, args.next())?
    } else {
        run_agy(program, args)?
    };
    let mut file = tempfile::NamedTempFile::new_in(dir)?;
    file.write_all(response.as_bytes())?;
    file.persist_noclobber(dir.join("turn-1.txt"))?;
    Ok(())
}

fn run_agy(program: OsString, args: impl Iterator<Item = OsString>) -> Result<String> {
    let mut command = crate::worker::build_probe_command(program.as_os_str());
    command
        .args(args)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::inherit());
    let mut child = command.spawn().context("could not start AGY")?;
    let mut stdout = Vec::new();
    let read = child
        .stdout
        .take()
        .context("AGY stdout pipe is unavailable")?
        .take(MAX_REPLY_BYTES + 1)
        .read_to_end(&mut stdout);
    if read.is_err() || stdout.len() as u64 > MAX_REPLY_BYTES {
        let _ = child.kill();
        let _ = child.wait();
        bail!("AGY response could not be read within the output limit");
    }
    if !child.wait().context("could not wait for AGY")?.success() {
        bail!("AGY exited unsuccessfully; no report was published");
    }
    Ok(parse_reply(&stdout)?.response)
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
