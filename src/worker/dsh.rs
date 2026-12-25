use std::{
    env,
    ffi::{OsStr, OsString},
    fs,
    path::{Path, PathBuf},
    process::Command,
};

use anyhow::{Context, Result, bail};

use super::command::{
    build_probe_command, expand_cmd_dir_token, is_windows_cmd_script, strip_enclosing_quotes,
    strip_parent_host_env_std, tokenize_cmd_line,
};

pub(super) fn resolve_bin() -> OsString {
    let bin = env::var_os("DSH_BIN")
        .filter(|bin| !bin.is_empty())
        .unwrap_or_else(|| "dsh".into());
    let path = Path::new(&bin);
    if path.is_absolute() || path.components().count() > 1 {
        return std::path::absolute(path).map_or(bin, PathBuf::into_os_string);
    }
    #[cfg(windows)]
    if let Some(found) = bin.to_str().and_then(super::command::find_in_windows_path) {
        return std::path::absolute(&found).map_or(found, PathBuf::into_os_string);
    }
    if let Some(paths) = env::var_os("PATH") {
        for dir in env::split_paths(&paths).filter(|dir| !dir.as_os_str().is_empty()) {
            let candidate = dir.join(&bin);
            if candidate.is_file() {
                return std::path::absolute(&candidate)
                    .unwrap_or(candidate)
                    .into_os_string();
            }
        }
    }
    let installed = if cfg!(windows) {
        env::var_os("LOCALAPPDATA")
            .filter(|home| !home.is_empty())
            .map(|home| {
                PathBuf::from(home)
                    .join("Programs/DeepSeek Harness/resources/runtime/cli/bin/dsh.cmd")
            })
    } else if cfg!(target_os = "macos") {
        Some(PathBuf::from(
            "/Applications/DeepSeek Harness.app/Contents/Resources/runtime/cli/bin/dsh",
        ))
    } else {
        env::var_os("HOME")
            .filter(|home| !home.is_empty())
            .map(|home| PathBuf::from(home).join(".local/bin/dsh"))
    };
    installed.filter(|path| path.is_file()).map_or_else(
        || {
            if cfg!(windows) {
                "dsh.cmd".into()
            } else {
                "dsh".into()
            }
        },
        |path| std::path::absolute(&path).unwrap_or(path).into_os_string(),
    )
}

pub(crate) fn validate_selection(model: Option<&str>, explicit_effort: bool) -> Result<()> {
    if model.is_some() {
        bail!(
            "DSH worker does not support --model; model selection is configured in the DSH profile"
        );
    }
    if explicit_effort {
        bail!("DSH worker does not support --effort");
    }
    Ok(())
}

pub(crate) fn launch_args() -> [&'static str; 4] {
    ["--profile", "headless", "--json", "-"]
}

pub(crate) fn parse_dsh_desktop_cmd_shim(
    cmd_dir: &Path,
    content: &str,
) -> Option<(OsString, Vec<OsString>)> {
    let sets_electron_node = content.lines().any(|raw| {
        raw.trim()
            .eq_ignore_ascii_case("set \"ELECTRON_RUN_AS_NODE=1\"")
    });
    if !sets_electron_node {
        return None;
    }
    for raw_line in content.lines() {
        let line = raw_line.trim().trim_start_matches('@').trim_start();
        let tokens = tokenize_cmd_line(line);
        if tokens.len() != 4 || tokens[1] != "--expose-internals" || tokens[3] != "%*" {
            continue;
        }
        let exe_token = strip_enclosing_quotes(&tokens[0]);
        let script_token = strip_enclosing_quotes(&tokens[2]);
        let script_lower = script_token.to_ascii_lowercase();
        let mut script_segments = script_token.split(['\\', '/']);
        if !exe_token.to_ascii_lowercase().ends_with(".exe")
            || !(script_lower.ends_with(".js")
                || script_lower.ends_with(".mjs")
                || script_lower.ends_with(".cjs"))
            || !script_segments.any(|part| part.eq_ignore_ascii_case("node_modules"))
            || script_segments.any(|part| part == "..")
        {
            continue;
        }
        let exe = expand_cmd_dir_token(exe_token, cmd_dir)?;
        let script = expand_cmd_dir_token(script_token, cmd_dir)?;
        return Some((
            exe.into_os_string(),
            vec![
                OsString::from("--expose-internals"),
                script.into_os_string(),
            ],
        ));
    }
    None
}

pub(crate) fn build_command(bin: &OsStr) -> Result<Command> {
    let path = Path::new(bin);
    if cfg!(windows) && is_windows_cmd_script(path) {
        let parent = path
            .parent()
            .context("DSH cmd shim has no parent directory")?;
        let content = fs::read_to_string(path).context("could not read DSH cmd shim")?;
        if let Some((program, prefix)) = parse_dsh_desktop_cmd_shim(parent, &content)
            .or_else(|| super::parse_windows_node_cmd_shim(parent, &content))
        {
            let mut command = Command::new(program);
            command.args(prefix);
            command.env("ELECTRON_RUN_AS_NODE", "1");
            strip_parent_host_env_std(&mut command);
            return Ok(command);
        }
        bail!("DSH requires an executable or a recognized Desktop/npm shim");
    }
    Ok(build_probe_command(bin))
}
