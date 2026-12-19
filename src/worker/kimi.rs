use std::{
    env,
    ffi::{OsStr, OsString},
    path::{Path, PathBuf},
    process::Command,
};

use anyhow::{Context, Result, bail};

use super::{
    build_probe_command,
    command::{is_windows_cmd_script, parse_windows_node_cmd_shim, strip_parent_host_env_std},
};

pub(super) fn resolve_bin() -> OsString {
    let bin = env::var_os("KIMI_BIN")
        .filter(|bin| !bin.is_empty())
        .unwrap_or_else(|| "kimi".into());
    let path = Path::new(&bin);
    if path.is_absolute() || path.components().count() > 1 {
        return std::path::absolute(path).map_or(bin, PathBuf::into_os_string);
    }
    if let Some(path_env) = env::var_os("PATH") {
        for dir in env::split_paths(&path_env).filter(|dir| !dir.as_os_str().is_empty()) {
            let candidate = dir.join(path);
            if cfg!(windows) && candidate.extension().is_none() {
                for suffix in ["exe", "cmd", "bat"] {
                    let file = candidate.with_extension(suffix);
                    if file.is_file() {
                        return std::path::absolute(&file).unwrap_or(file).into_os_string();
                    }
                }
            } else if candidate.is_file() {
                return std::path::absolute(&candidate)
                    .unwrap_or(candidate)
                    .into_os_string();
            }
        }
    }
    bin
}

pub(crate) fn build_command(bin: &OsStr) -> Result<Command> {
    if cfg!(windows) {
        let path = Path::new(bin);
        if is_windows_cmd_script(path) {
            let parent = path
                .parent()
                .context("Kimi npm shim has no parent directory")?;
            let content = std::fs::read_to_string(path).context("could not read Kimi npm shim")?;
            let (program, prefix) = parse_windows_node_cmd_shim(parent, &content)
                .context("Kimi requires a native executable or recognized Node shim")?;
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
            bail!("Kimi requires a native executable or recognized Node shim");
        }
    }
    Ok(build_probe_command(bin))
}

pub(crate) fn validate_effort(explicit_effort: bool) -> Result<()> {
    if explicit_effort {
        bail!("Kimi worker does not support --effort");
    }
    Ok(())
}

pub(crate) fn reported_version(output: &str) -> Option<semver::Version> {
    let version = semver::Version::parse(output.trim()).ok()?;
    (version.major == 2 && version.pre.is_empty() && version >= semver::Version::new(2, 10, 1))
        .then_some(version)
}

pub(super) fn has_acp(help: &str) -> bool {
    help.lines().any(|line| {
        line.split_whitespace().next() == Some("acp")
            && line.contains("Agent Client Protocol")
            && line.contains("stdio")
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn refuses_legacy_or_unverified_kimi_cli() {
        assert_eq!(
            reported_version("2.10.1\n"),
            Some(semver::Version::new(2, 10, 1))
        );
        for unsupported in ["kimi, version 1.40.0", "2.10.0", "2.11.0-alpha.1", "3.0.0"] {
            assert_eq!(reported_version(unsupported), None);
        }
        assert!(has_acp(
            "  acp  Run kimi-code as an Agent Client Protocol (ACP) server over stdio."
        ));
        assert!(!has_acp("  --print  Agent Client Protocol output"));
    }
}
