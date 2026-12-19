use std::{
    env,
    ffi::{OsStr, OsString},
    path::Path,
    process::Command,
};

use anyhow::{Context, Result, bail};

use super::{
    WorkerLaunch, build_probe_command,
    command::{is_windows_cmd_script, parse_windows_node_cmd_shim, strip_parent_host_env_std},
};

pub(super) fn resolve_bin() -> OsString {
    let bin = env::var_os("OPENCODE_BIN")
        .filter(|bin| !bin.is_empty())
        .unwrap_or_else(|| "opencode".into());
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

pub(crate) fn build_command(bin: &OsStr) -> Result<Command> {
    let path = Path::new(bin);
    if cfg!(windows) && is_windows_cmd_script(path) {
        // Resolve recognized npm/pnpm shims to Node; never send a prompt through cmd.exe.
        let parent = path
            .parent()
            .context("OpenCode npm shim has no parent directory")?;
        let content = std::fs::read_to_string(path).context("could not read OpenCode npm shim")?;
        let (program, prefix) = parse_windows_node_cmd_shim(parent, &content)
            .context("OpenCode requires an executable or a recognized npm Node shim")?;
        let mut command = Command::new(program);
        command.args(prefix);
        strip_parent_host_env_std(&mut command);
        return Ok(command);
    }
    Ok(build_probe_command(bin))
}

pub(crate) fn validate_selection(model: Option<&str>, explicit_effort: bool) -> Result<()> {
    if explicit_effort {
        bail!("OpenCode worker does not support --effort; native variant mappings are unverified");
    }
    if let Some(model) = model {
        if model.contains('#') {
            bail!("OpenCode worker does not support an explicit #variant");
        }
        if model.starts_with('-') || !model.contains('/') || model.split('/').any(str::is_empty) {
            bail!("OpenCode requires a native provider/model identifier");
        }
    }
    Ok(())
}

pub(crate) fn launch_args(prompt: &str, launch: &WorkerLaunch) -> Vec<OsString> {
    let mut args: Vec<OsString> = ["run", "--standalone", "--format", "json"]
        .into_iter()
        .map(OsString::from)
        .collect();
    if let Some(model) = launch.model() {
        args.push(OsString::from("--model"));
        args.push(OsString::from(model));
    }
    args.push(OsString::from("--"));
    args.push(OsString::from(prompt));
    args
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn selection_preserves_provider_model_and_rejects_explicit_variant() {
        for model in ["p/model", "p/organisation/model"] {
            assert!(validate_selection(Some(model), false).is_ok());
        }
        for model in [
            "bare",
            "/model",
            "p/",
            "p//model",
            "p/model#high",
            "-p/model",
        ] {
            assert!(validate_selection(Some(model), false).is_err());
        }
        assert!(validate_selection(None, false).is_ok());
        assert!(validate_selection(Some("p/model"), true).is_err());
    }
}
