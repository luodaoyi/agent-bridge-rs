use std::{
    env,
    ffi::{OsStr, OsString},
    fs,
    path::Path,
};

use anyhow::{Context, Result};

pub(super) fn resolve_bin() -> OsString {
    let bin = env::var_os("GEMINI_BIN")
        .filter(|bin| !bin.is_empty())
        .unwrap_or_else(|| "gemini".into());
    let path = Path::new(&bin);
    if path.is_absolute() || path.components().count() > 1 {
        return std::path::absolute(path).map_or(bin, |path| path.into_os_string());
    }
    if let Some(path_env) = env::var_os("PATH") {
        for dir in env::split_paths(&path_env).filter(|dir| !dir.as_os_str().is_empty()) {
            let candidate = dir.join(path);
            if cfg!(windows) && candidate.extension().is_none() {
                for extension in ["exe", "cmd", "bat"] {
                    let file = candidate.with_extension(extension);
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

pub(crate) fn build_gemini_command(bin: &OsStr) -> Result<std::process::Command> {
    let path = Path::new(bin);
    if cfg!(windows) && super::command::is_windows_cmd_script(path) {
        // Accept the npm shim only when it resolves to a direct Node invocation.
        // An arbitrary prompt must never be passed through cmd.exe.
        let dir = path
            .parent()
            .context("Gemini npm shim has no parent directory")?;
        let content = fs::read_to_string(path).context("could not read Gemini npm shim")?;
        let (program, args) = super::parse_windows_node_cmd_shim(dir, &content)
            .context("Gemini requires an executable or a recognized npm Node shim")?;
        let mut command = std::process::Command::new(program);
        command.args(args);
        super::strip_parent_host_env_std(&mut command);
        return Ok(command);
    }
    Ok(super::build_probe_command(bin))
}
