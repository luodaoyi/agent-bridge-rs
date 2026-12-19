use std::{
    env,
    ffi::{OsStr, OsString},
    path::Path,
    process::Command,
};

use anyhow::{Context, Result, bail};

use super::{
    build_probe_command,
    command::{is_windows_cmd_script, parse_windows_node_cmd_shim, strip_parent_host_env_std},
};

pub(super) fn resolve_bin() -> OsString {
    if let Some(bin) = env::var_os("QODER_BIN").filter(|bin| !bin.is_empty()) {
        return bin;
    }
    #[cfg(windows)]
    return super::command::find_in_windows_path("qoder").unwrap_or_else(|| "qoder.exe".into());
    #[cfg(not(windows))]
    "qoder".into()
}

pub(crate) fn build_command(bin: &OsStr) -> Result<Command> {
    let path = Path::new(bin);
    if cfg!(windows) {
        if is_windows_cmd_script(path) {
            let parent = path
                .parent()
                .context("Qoder CLI npm shim has no parent directory")?;
            let content =
                std::fs::read_to_string(path).context("could not read Qoder CLI npm shim")?;
            let (program, prefix) = parse_windows_node_cmd_shim(parent, &content)
                .context("Qoder CLI requires a native executable or recognized Node shim")?;
            let mut command = Command::new(program);
            command.args(prefix);
            strip_parent_host_env_std(&mut command);
            return Ok(command);
        }
        if !path
            .extension()
            .and_then(OsStr::to_str)
            .is_some_and(|ext| ext.eq_ignore_ascii_case("exe"))
        {
            bail!("Qoder CLI requires a native executable or recognized Node shim");
        }
    }
    Ok(build_probe_command(bin))
}

pub(crate) fn validate_effort(explicit_effort: bool) -> Result<()> {
    if explicit_effort {
        bail!("Qoder CLI worker does not support --effort");
    }
    Ok(())
}

pub(crate) fn reported_version(output: &str) -> Option<semver::Version> {
    let version = semver::Version::parse(output.trim()).ok()?;
    // Only the upstream build whose raw JSONL producer was inspected.
    (version == semver::Version::new(1, 2, 1)).then_some(version)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn version_gate_refuses_pre_release_and_unverified_series() {
        assert_eq!(
            reported_version("1.2.1\n"),
            Some(semver::Version::new(1, 2, 1))
        );
        for unsupported in ["1.2.0", "1.2.1-preview", "1.2.2", "1.3.0", "Qoder CLI"] {
            assert_eq!(reported_version(unsupported), None);
        }
    }
}
