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
    let configured = env::var_os("CURSOR_AGENT_BIN").filter(|bin| !bin.is_empty());
    if let Some(bin) = &configured {
        let path = Path::new(bin);
        if path.is_absolute() || path.components().count() > 1 {
            return std::path::absolute(path).map_or_else(|_| bin.clone(), PathBuf::into_os_string);
        }
    }
    if let Some(path_env) = env::var_os("PATH") {
        // Never implicitly find the "cursor" editor launcher.
        let defaults = [OsStr::new("cursor-agent")];
        let configured_name = configured.as_deref();
        let names = if configured_name.is_some() {
            configured_name.as_slice()
        } else {
            &defaults[..]
        };
        for name in names {
            for dir in env::split_paths(&path_env).filter(|dir| !dir.as_os_str().is_empty()) {
                let path = dir.join(name);
                if cfg!(windows) && path.extension().is_none() {
                    for extension in ["exe", "cmd", "bat"] {
                        let file = path.with_extension(extension);
                        if file.is_file() {
                            return std::path::absolute(&file).unwrap_or(file).into_os_string();
                        }
                    }
                } else if path.is_file() {
                    return std::path::absolute(&path).unwrap_or(path).into_os_string();
                }
            }
        }
    }
    configured.unwrap_or_else(|| {
        if cfg!(windows) {
            "cursor-agent.exe"
        } else {
            "cursor-agent"
        }
        .into()
    })
}

pub(crate) fn build_command(bin: &OsStr) -> Result<Command> {
    let path = Path::new(bin);
    if path
        .file_stem()
        .and_then(OsStr::to_str)
        .is_some_and(|name| name.eq_ignore_ascii_case("cursor"))
    {
        bail!("Cursor editor launcher is not the Cursor Agent CLI");
    }
    if cfg!(windows) {
        if is_windows_cmd_script(path) {
            // A recognized npm/pnpm wrapper can be unwrapped to native argv.
            // Do not route arbitrary prompt text through cmd.exe or PowerShell.
            let parent = path
                .parent()
                .context("Cursor Agent npm shim has no parent directory")?;
            let content =
                std::fs::read_to_string(path).context("could not read Cursor Agent npm shim")?;
            let (program, prefix) = parse_windows_node_cmd_shim(parent, &content)
                .context("Cursor Agent requires an executable or a recognized npm Node shim")?;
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
            bail!("Cursor Agent Windows launcher is not a supported executable");
        }
    }
    Ok(build_probe_command(bin))
}

pub(crate) fn validate_options(model: Option<&str>, explicit_effort: bool) -> Result<()> {
    if explicit_effort {
        bail!("Cursor Agent worker does not support --effort; select a native model ID instead");
    }
    if model.is_some_and(|model| model.starts_with('-')) {
        bail!("Cursor Agent model ID must not be an option");
    }
    Ok(())
}

pub(super) fn reported_version(output: &str) -> Option<&str> {
    let output = output.trim();
    let version = ["Cursor Agent CLI ", "cursor-agent ", "agent "]
        .iter()
        .find_map(|prefix| output.strip_prefix(prefix))
        .unwrap_or(output)
        .trim();
    let (date, hash) = version.split_once('-')?;
    let mut parts = date.split('.');
    let year = parts.next()?;
    let month = parts.next()?;
    let day = parts.next()?;
    if parts.next().is_none()
        && year.len() == 4
        && year.bytes().all(|b| b.is_ascii_digit())
        && month.len() == 2
        && month.parse::<u8>().is_ok_and(|n| (1..=12).contains(&n))
        && day.len() == 2
        && day.parse::<u8>().is_ok_and(|n| (1..=31).contains(&n))
        && (7..=40).contains(&hash.len())
        && hash.bytes().all(|b| b.is_ascii_hexdigit())
    {
        Some(version)
    } else {
        None
    }
}

pub(crate) fn launch_args(prompt: &str, launch: &WorkerLaunch) -> Vec<OsString> {
    let mut args: Vec<OsString> = ["--print", "--output-format", "json"]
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
    fn detects_cursor_agent_date_revision_not_editor_version() {
        let token = "2026.10.22-27dcf5f";
        assert_eq!(reported_version(token), Some(token));
        assert_eq!(
            reported_version("Cursor Agent CLI 2026.10.22-27dcf5f"),
            Some(token)
        );
        for value in [
            "2.6.21",
            "cursor 2.6.21",
            "2026.13.32-27dcf5f",
            "2026.10.22-not-a-revision",
        ] {
            assert!(reported_version(value).is_none(), "{value}");
        }
        assert!(build_command(OsStr::new("cursor.exe")).is_err());
        assert!(validate_options(Some("--force"), false).is_err());
        assert!(validate_options(Some("provider/model"), false).is_ok());
    }
}
