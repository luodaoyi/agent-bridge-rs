use std::{env, ffi::OsStr, ffi::OsString, fs, path::Path, path::PathBuf};

use anyhow::{Context, Result, bail};

use super::WorkerLaunch;

pub(super) fn resolve_agy_bin() -> OsString {
    if let Some(bin) = env::var_os("AGY_BIN").filter(|bin| !bin.is_empty()) {
        return bin;
    }
    #[cfg(windows)]
    if let Some(found) = super::command::find_in_windows_path("agy") {
        return std::path::absolute(&found)
            .unwrap_or_else(|_| PathBuf::from(found))
            .into_os_string();
    }
    let name = if cfg!(windows) { "agy.exe" } else { "agy" };
    #[cfg(not(windows))]
    if let Some(path) = env::var_os("PATH")
        && let Some(found) = env::split_paths(&path)
            .filter(|dir| !dir.as_os_str().is_empty())
            .map(|dir| dir.join(name))
            .find(|file| file.is_file())
    {
        return std::path::absolute(&found)
            .unwrap_or(found)
            .into_os_string();
    }
    let installed = if cfg!(windows) {
        env::var_os("LOCALAPPDATA")
            .filter(|home| !home.is_empty())
            .map(|home| PathBuf::from(home).join("agy").join("bin").join(name))
    } else {
        env::var_os("HOME")
            .filter(|home| !home.is_empty())
            .map(|home| PathBuf::from(home).join(".local").join("bin").join(name))
    };
    installed
        .filter(|path| path.is_file())
        .map_or_else(|| OsString::from(name), PathBuf::into_os_string)
}

pub(crate) fn validate_agy_create(prompt: Option<&str>, always_approve: bool) -> Result<()> {
    if always_approve {
        bail!("--always-approve is not supported for the AGY worker");
    }
    if prompt.is_none_or(|value| value.trim().is_empty()) {
        bail!("AGY worker requires a non-empty --prompt");
    }
    Ok(())
}

pub(crate) fn build_agy_command(bin: &OsStr) -> Result<std::process::Command> {
    let path = Path::new(bin);
    if cfg!(windows) && super::command::is_windows_cmd_script(path) {
        let parent = path
            .parent()
            .context("AGY cmd shim has no parent directory")?;
        let content = fs::read_to_string(path).context("could not read AGY cmd shim")?;
        let (program, prefix) = super::parse_windows_node_cmd_shim(parent, &content)
            .context("AGY requires an executable or a recognized npm/pnpm shim")?;
        let mut command = std::process::Command::new(program);
        command.args(prefix);
        super::strip_parent_host_env_std(&mut command);
        return Ok(command);
    }
    Ok(super::build_probe_command(bin))
}

pub(crate) fn agy_launch_args(prompt: &str, launch: &WorkerLaunch) -> Vec<OsString> {
    let mut args = Vec::new();
    if let Some(model) = launch.model() {
        args.extend([OsString::from("--model"), OsString::from(model)]);
    }
    if let Some(effort) = &launch.receipt.applied.effort {
        args.extend([OsString::from("--effort"), OsString::from(effort)]);
    }
    args.extend(
        [
            "--output-format",
            "json",
            "--disable-slash-commands",
            "--no-server",
            "--settings",
            r#"{"agentMode":""}"#,
            "--print",
            prompt,
        ]
        .into_iter()
        .map(OsString::from),
    );
    args
}
