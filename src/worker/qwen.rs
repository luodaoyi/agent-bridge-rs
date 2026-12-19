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
    if let Some(bin) = env::var_os("QWEN_BIN").filter(|bin| !bin.is_empty()) {
        return bin;
    }
    #[cfg(windows)]
    return super::command::find_in_windows_path("qwen").unwrap_or_else(|| "qwen.exe".into());
    #[cfg(not(windows))]
    "qwen".into()
}

pub(crate) fn build_command(bin: &OsStr) -> Result<Command> {
    let path = Path::new(bin);
    if path
        .file_stem()
        .and_then(OsStr::to_str)
        .is_some_and(|name| name.eq_ignore_ascii_case("gemini"))
    {
        bail!("Qwen Code worker does not use Gemini CLI");
    }
    if cfg!(windows) {
        if is_windows_cmd_script(path) {
            let parent = path
                .parent()
                .context("Qwen Code npm shim has no parent directory")?;
            let content =
                std::fs::read_to_string(path).context("could not read Qwen Code npm shim")?;
            let (program, prefix) = parse_windows_node_cmd_shim(parent, &content)
                .context("Qwen Code requires a native executable or recognized Node shim")?;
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
            bail!("Qwen Code requires a native executable or recognized Node shim");
        }
    }
    Ok(build_probe_command(bin))
}

pub(crate) fn validate_effort(explicit_effort: bool) -> Result<()> {
    if explicit_effort {
        bail!("Qwen Code worker does not support --effort");
    }
    Ok(())
}

pub(crate) fn reported_version(output: &str) -> Option<semver::Version> {
    let version = semver::Version::parse(output.trim()).ok()?;
    // The terminal_reason field landed in the 0.30 release series. Only
    // declare the series whose tagged one-shot producer we checked.
    (version.major == 0 && version.minor == 30 && version.patch >= 6 && version.pre.is_empty())
        .then_some(version)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn version_gate_refuses_pre_release_and_unverified_series() {
        assert_eq!(
            reported_version("0.30.6\n"),
            Some(semver::Version::new(0, 30, 6))
        );
        for unsupported in ["0.30.5", "0.30.6-preview", "0.31.0", "1.0.0", "Qwen Code"] {
            assert_eq!(reported_version(unsupported), None);
        }
    }
}
