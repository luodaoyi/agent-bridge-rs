use std::{
    env,
    ffi::{OsStr, OsString},
    path::{Path, PathBuf},
    process::Command,
};

use anyhow::{Context, Result, bail};

use super::{
    WorkerLaunch, build_probe_command,
    command::{is_windows_cmd_script, parse_windows_node_cmd_shim, strip_parent_host_env_std},
};

pub(super) fn resolve_bin() -> OsString {
    let bin = env::var_os("COPILOT_BIN")
        .filter(|bin| !bin.is_empty())
        .unwrap_or_else(|| "copilot".into());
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
    let path = Path::new(bin);
    if path
        .file_stem()
        .and_then(OsStr::to_str)
        .is_some_and(|name| {
            name.eq_ignore_ascii_case("gh") || name.eq_ignore_ascii_case("gh-copilot")
        })
    {
        bail!("standalone Copilot CLI is required; gh and legacy extensions are not supported");
    }
    if cfg!(windows) {
        if is_windows_cmd_script(path) {
            // A recognized npm/pnpm wrapper can be unwrapped to native argv.
            // Do not route arbitrary prompt text through cmd.exe or PowerShell.
            let parent = path
                .parent()
                .context("Copilot npm shim has no parent directory")?;
            let content =
                std::fs::read_to_string(path).context("could not read Copilot npm shim")?;
            let (program, prefix) = parse_windows_node_cmd_shim(parent, &content)
                .context("Copilot requires an executable or a recognized npm Node shim")?;
            let mut command = Command::new(program);
            command.args(prefix);
            strip_parent_host_env_std(&mut command);
            return Ok(configure(command));
        }
        if !path
            .extension()
            .and_then(OsStr::to_str)
            .is_some_and(|ext| ext.eq_ignore_ascii_case("exe"))
        {
            bail!("Copilot Windows launcher is not a supported executable");
        }
    }
    Ok(configure(build_probe_command(bin)))
}

fn configure(mut command: Command) -> Command {
    command
        .arg("--no-auto-update")
        .env_remove("COPILOT_ALLOW_ALL")
        .env_remove("COPILOT_ASSISTED_APPROVAL")
        .env_remove("GITHUB_COPILOT_PROMPT_MODE_EXTENSIONS");
    command
}

pub(crate) fn validate_options(model: Option<&str>, explicit_effort: bool) -> Result<()> {
    if explicit_effort {
        bail!("Copilot worker does not support --effort; select a native model ID instead");
    }
    if model.is_some_and(|model| model.starts_with('-')) {
        bail!("Copilot model ID must not be an option");
    }
    Ok(())
}

pub(super) fn reported_version(output: &str) -> Option<semver::Version> {
    let headline = output.trim().lines().next()?;
    let native = headline.strip_prefix("GitHub Copilot CLI ")?;
    let version = semver::Version::parse(native.trim_end_matches('.')).ok()?;
    (version.major == 1 && version.pre.is_empty() && version >= semver::Version::new(1, 0, 108))
        .then_some(version)
}

pub(crate) fn launch_args(prompt: &str, launch: &WorkerLaunch) -> Vec<OsString> {
    let mut args = vec!["--output-format".into(), "json".into()];
    if let Some(model) = launch.model() {
        args.push("--model".into());
        args.push(model.into());
    }
    args.push(format!("--prompt={prompt}").into());
    args
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_accepts_supported_standalone_version() {
        assert_eq!(
            reported_version("GitHub Copilot CLI 1.0.108.\nRun update."),
            Some(semver::Version::new(1, 0, 108))
        );
        for value in [
            "gh version 2.88.0",
            "1.0.108",
            "GitHub Copilot CLI 1.0.107.",
            "GitHub Copilot CLI 1.0.108-1.",
            "GitHub Copilot CLI 2.0.0.",
        ] {
            assert!(reported_version(value).is_none(), "{value}");
        }
        assert!(build_command(OsStr::new("gh.exe")).is_err());
        assert!(build_command(OsStr::new("gh-copilot")).is_err());
        assert!(validate_options(Some("--allow-all-tools"), false).is_err());
    }
}
