use std::{
    ffi::OsStr,
    io::{Read, Seek},
    process::Stdio,
    time::Duration,
};

use anyhow::{Result, bail};
use portable_pty::CommandBuilder;
use semver::Version;
use serde::Serialize;

use super::{build_probe_command, worker_bin_exists_for_launch};
use crate::{
    protocol::{LaunchEffort, LaunchReceipt, LaunchSelection, WorkerKind},
    version_check::wait_for_probe,
};

#[derive(Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub(crate) enum CapabilityStatus {
    NotInstalled,
    Unknown,
    Unsupported,
    Available,
}

impl CapabilityStatus {
    pub(crate) fn is_available(self) -> bool {
        self == Self::Available
    }
}

#[derive(Serialize)]
pub(crate) struct WorkerCapabilities {
    pub(crate) availability: CapabilityStatus,
    pub(crate) version: Option<String>,
    pub(crate) model: CapabilityStatus,
    pub(crate) effort: CapabilityStatus,
    effort_levels: Vec<&'static str>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(crate) headless: Option<CapabilityStatus>,
    result: WorkerResultCapabilities,
    #[serde(skip)]
    effort_flag: Option<&'static str>,
}

#[derive(Serialize)]
struct WorkerResultCapabilities {
    completion_evidence: &'static str,
    output: &'static str,
    quota: CapabilityStatus,
}

pub(crate) struct WorkerLaunch {
    pub(crate) receipt: LaunchReceipt,
    effort_args: Option<(&'static str, String)>,
}

impl WorkerLaunch {
    pub(crate) fn model(&self) -> Option<&str> {
        self.receipt.applied.model.as_deref()
    }

    pub(crate) fn apply(&self, command: &mut CommandBuilder) {
        if let Some((flag, value)) = &self.effort_args {
            command.arg(flag);
            command.arg(value);
        }
    }
}

const LEVELS: &[&str] = &["off", "minimal", "low", "medium", "high", "xhigh", "max"];

pub(crate) fn plan_worker_launch(
    worker: WorkerKind,
    bin: &OsStr,
    model: Option<String>,
    effort: Option<LaunchEffort>,
) -> Result<WorkerLaunch> {
    let requested = effort.map(|value| value.as_str());
    let existing = if worker == WorkerKind::Pi {
        model
            .as_deref()
            .and_then(|value| value.rsplit_once(':'))
            .and_then(|(base, tail)| (!base.is_empty() && LEVELS.contains(&tail)).then_some(tail))
    } else {
        None
    };
    if worker == WorkerKind::OpenCode {
        super::opencode::validate_selection(model.as_deref(), effort.is_some())?;
    } else if worker == WorkerKind::CursorAgent {
        super::cursor_agent::validate_options(model.as_deref(), effort.is_some())?;
    } else if worker == WorkerKind::Kimi {
        super::kimi::validate_effort(effort.is_some())?;
    }
    let headless = worker
        .is_headless()
        .then(|| probe_worker_capabilities(worker, bin));
    if let Some(capabilities) = &headless {
        if capabilities.headless != Some(CapabilityStatus::Available) {
            let mode = if worker == WorkerKind::Kimi {
                "ACP"
            } else {
                "JSON"
            };
            bail!(
                "{worker} headless {mode} launch capability is unavailable or could not be verified; run doctor --worker {worker}"
            );
        }
        if model.is_some() && capabilities.model != CapabilityStatus::Available {
            bail!(
                "{worker} model override is unavailable or could not be verified; run doctor --worker {worker}"
            );
        }
    }
    let mut applied_effort = existing.map(str::to_owned);
    let mut effort_args = None;
    if let Some(level) = requested {
        if let Some(suffix) = existing
            && suffix != level
        {
            bail!("Pi model thinking suffix {suffix} conflicts with requested effort {level}");
        }
        let capabilities = headless.unwrap_or_else(|| probe_worker_capabilities(worker, bin));
        let Some(flag) = capabilities.effort_flag else {
            bail!(
                "{} reasoning effort capability is unavailable or could not be verified; run doctor",
                worker.as_str()
            );
        };
        if !capabilities.effort_levels.contains(&level) {
            bail!(
                "{} installed version does not have verified support for effort {level}",
                worker.as_str()
            );
        }
        // Reuse the legacy suffix rather than adding an overriding flag.
        if existing.is_none() {
            let native = if level == "off" && worker != WorkerKind::Pi {
                "none"
            } else {
                level
            };
            let value = if worker == WorkerKind::Codex {
                format!("model_reasoning_effort=\"{native}\"")
            } else {
                native.to_owned()
            };
            applied_effort = Some(native.to_owned());
            effort_args = Some((flag, value));
        }
    }
    Ok(WorkerLaunch {
        receipt: LaunchReceipt {
            requested: LaunchSelection {
                model: model.clone(),
                effort: requested.map(str::to_owned),
            },
            applied: LaunchSelection {
                model: if worker == WorkerKind::Kimi {
                    None
                } else {
                    model
                },
                effort: applied_effort,
            },
            effective: LaunchSelection::default(),
        },
        effort_args,
    })
}

pub(crate) fn probe_worker_capabilities(worker: WorkerKind, bin: &OsStr) -> WorkerCapabilities {
    use CapabilityStatus::{Available, NotInstalled, Unknown, Unsupported};
    let mut result = WorkerCapabilities {
        availability: Unknown,
        version: None,
        model: Unknown,
        effort: Unknown,
        effort_levels: Vec::new(),
        headless: worker.is_headless().then_some(Unknown),
        result: match worker {
            WorkerKind::Agy
            | WorkerKind::OpenCode
            | WorkerKind::Gemini
            | WorkerKind::CursorAgent
            | WorkerKind::Kimi => WorkerResultCapabilities {
                completion_evidence: "unverified",
                output: "unverified",
                quota: Unknown,
            },
            WorkerKind::Pi => WorkerResultCapabilities {
                completion_evidence: "pi_extension",
                output: "pi_turn_transcript",
                quota: Unknown,
            },
            WorkerKind::Grok | WorkerKind::Codex => WorkerResultCapabilities {
                completion_evidence: "worker_hooks",
                output: "terminal_only",
                quota: Unknown,
            },
        },
        effort_flag: None,
    };
    if !worker_bin_exists_for_launch(bin) {
        result.availability = NotInstalled;
        result.model = NotInstalled;
        result.effort = NotInstalled;
        if worker.is_headless() {
            result.headless = Some(NotInstalled);
        }
        return result;
    }
    let Some(version_text) = probe_text(worker, bin, &["--version"]) else {
        return result;
    };
    let version = if worker == WorkerKind::CursorAgent {
        let Some(native) = super::cursor_agent::reported_version(&version_text) else {
            return result;
        };
        result.version = Some(native.to_owned());
        None
    } else {
        let Some(semver) = reported_version(worker, &version_text) else {
            return result;
        };
        result.version = Some(semver.to_string());
        Some(semver)
    };
    result.availability = Available;
    let help_args: &[&str] = if worker == WorkerKind::OpenCode {
        &["run", "--help"]
    } else {
        &["--help"]
    };
    let Some(help) = probe_text(worker, bin, help_args) else {
        return result;
    };
    if let Some(source) = worker.headless_result_source() {
        let headless = if worker == WorkerKind::Agy {
            [
                "--print",
                "--disable-slash-commands",
                "--no-server",
                "--settings",
            ]
            .iter()
            .all(|flag| option_line(&help, flag).is_some())
                && option_line(&help, "--output-format")
                    .is_some_and(|line| words(line).any(|value| value == "json"))
        } else if worker == WorkerKind::Gemini {
            option_line(&help, "--prompt").is_some() && gemini_json_output(&help)
        } else if worker == WorkerKind::OpenCode {
            version.as_ref().is_some_and(|version| {
                version.major == 2 && version.pre.is_empty() && *version >= Version::new(2, 0, 22)
            }) && option_line(&help, "--standalone").is_some()
                && declared_json_format(&help, "--format")
        } else if worker == WorkerKind::Kimi {
            super::kimi::has_acp(&help)
        } else {
            option_line(&help, "--print").is_some()
                && declared_json_format(&help, "--output-format")
        };
        if headless {
            result.headless = Some(Available);
            result.result.completion_evidence = source;
            result.result.output = source;
        } else {
            result.headless = Some(Unsupported);
        }
    }
    result.model = if (worker == WorkerKind::Kimi && result.headless == Some(Available))
        || option_line(&help, "--model").is_some()
    {
        Available
    } else {
        Unsupported
    };
    let Some(version) = version else {
        result.effort = Unsupported;
        return result;
    };
    let flag = match worker {
        WorkerKind::Codex if option_line(&help, "--config").is_some() => {
            // Tagged config + protocol: 0.100.0 has the first six levels; 0.179.0 also has max.
            if !version.pre.is_empty() || version < Version::new(0, 100, 0) {
                return result;
            }
            let count = if version >= Version::new(0, 179, 0) {
                LEVELS.len()
            } else {
                LEVELS.len() - 1
            };
            result.effort_levels.extend_from_slice(&LEVELS[..count]);
            "-c"
        }
        WorkerKind::Pi => {
            let Some(line) = option_line(&help, "--thinking") else {
                result.effort = Unsupported;
                return result;
            };
            if version.pre.is_empty() && version >= Version::new(1, 10, 0) {
                result.effort_levels.extend_from_slice(LEVELS);
            } else {
                result.effort_levels.extend(
                    LEVELS
                        .iter()
                        .copied()
                        .filter(|level| words(line).any(|word| word == *level)),
                );
                if result.effort_levels.is_empty() {
                    return result;
                }
            }
            "--thinking"
        }
        WorkerKind::Agy => {
            let Some(line) = option_line(&help, "--effort") else {
                result.effort = Unsupported;
                return result;
            };
            // Local CLI vocabulary only; the selected model can support a subset.
            for level in LEVELS.iter().copied().filter(|level| *level != "minimal") {
                let native = if level == "off" { "none" } else { level };
                if words(line).any(|value| value == native) {
                    result.effort_levels.push(level);
                }
            }
            if result.effort_levels.is_empty() {
                return result;
            }
            "--effort"
        }
        WorkerKind::Grok if option_line(&help, "--effort").is_some() => {
            result.effort_levels.extend_from_slice(LEVELS);
            "--effort"
        }
        _ => {
            result.effort = Unsupported;
            return result;
        }
    };
    result.effort = Available;
    result.effort_flag = Some(flag);
    result
}

fn words(text: &str) -> impl Iterator<Item = &str> {
    text.split(|c: char| !c.is_ascii_alphanumeric() && c != '-' && c != '_')
        .filter(|word| !word.is_empty())
}

fn option_line<'a>(text: &'a str, flag: &str) -> Option<&'a str> {
    text.lines().map(str::trim_start).find(|line| {
        let mut declaration = *line;
        while declaration.starts_with('-') {
            let end = declaration
                .find(|c: char| c.is_ascii_whitespace() || matches!(c, ',' | '<' | '[' | '='))
                .unwrap_or(declaration.len());
            let (name, rest) = declaration.split_at(end);
            if name == flag {
                return true;
            }
            let next = rest.trim_start_matches([' ', '\t']);
            if let Some(alias) = next.strip_prefix(',') {
                declaration = alias.trim_start();
            } else if rest.starts_with(' ') && rest.len() == next.len() + 1 {
                declaration = next;
            } else {
                break;
            }
        }
        false
    })
}

// Choices may be on a more indented continuation; don't accept unrelated JSON options.
fn declared_json_format(help: &str, flag: &str) -> bool {
    let mut lines = help.lines();
    let Some(line) = lines.find(|line| option_line(line, flag).is_some()) else {
        return false;
    };
    let indent = line.len() - line.trim_start().len();
    std::iter::once(line)
        .chain(lines.take_while(|line| {
            let trimmed = line.trim_start();
            !trimmed.is_empty() && !trimmed.starts_with('-') && line.len() - trimmed.len() > indent
        }))
        .flat_map(words)
        .any(|word| word == "json")
}

// Gemini's yargs help places choices on the declaration or on an
// indented continuation. Only inspect the output-format option's own block.
fn gemini_json_output(help: &str) -> bool {
    let mut lines = help.lines();
    let Some(line) = lines.find(|line| option_line(line, "--output-format").is_some()) else {
        return false;
    };
    let indent = line.len() - line.trim_start().len();
    let mut block = line.to_owned();
    for line in lines {
        let trimmed = line.trim_start();
        if trimmed.is_empty() || trimmed.starts_with('-') || line.len() - trimmed.len() <= indent {
            break;
        }
        block.push(' ');
        block.push_str(trimmed);
    }
    block.split_once("[choices:").is_some_and(|(_, tail)| {
        tail.split_once(']').is_some_and(|(choices, _)| {
            choices
                .split(',')
                .any(|value| value.trim().trim_matches('"') == "json")
        })
    })
}

fn reported_version(worker: WorkerKind, output: &str) -> Option<Version> {
    let output = output.trim();
    let product_names: &[&str] = match worker {
        WorkerKind::Codex => &["codex-cli", "codex"],
        WorkerKind::Grok => &["grok build", "grok-build", "grok-cli", "grok"],
        WorkerKind::Pi => &["pi"],
        WorkerKind::Agy => &["agy", "Antigravity CLI", "Antigravity"],
        WorkerKind::OpenCode => &["opencode", "OpenCode"],
        WorkerKind::Gemini => &["gemini", "Gemini CLI"],
        WorkerKind::CursorAgent => return None,
        WorkerKind::Kimi => return super::kimi::reported_version(output),
    };
    let candidate = product_names
        .iter()
        .find_map(|name| {
            output
                .strip_prefix(name)
                .and_then(|rest| rest.strip_prefix(' '))
                .map(str::trim)
        })
        .unwrap_or(output);
    Version::parse(candidate.strip_prefix('v').unwrap_or(candidate)).ok()
}

fn probe_text(worker: WorkerKind, bin: &OsStr, args: &[&str]) -> Option<String> {
    let mut output = tempfile::tempfile().ok()?;
    let mut command = match worker {
        WorkerKind::OpenCode => super::opencode::build_command(bin).ok()?,
        WorkerKind::Gemini => super::build_gemini_command(bin).ok()?,
        WorkerKind::CursorAgent => super::cursor_agent::build_command(bin).ok()?,
        WorkerKind::Kimi => super::kimi::build_command(bin).ok()?,
        _ => build_probe_command(bin),
    };
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        command.creation_flags(windows_sys::Win32::System::Threading::CREATE_NO_WINDOW);
    }
    let mut child = command
        .args(args)
        .stdin(Stdio::null())
        .stdout(output.try_clone().ok()?)
        .stderr(output.try_clone().ok()?)
        .spawn()
        .ok()?;
    if !wait_for_probe(&mut child, Duration::from_secs(2))
        .ok()?
        .success()
    {
        return None;
    }
    output.rewind().ok()?;
    let mut text = String::new();
    output.take(128 * 1024).read_to_string(&mut text).ok()?;
    Some(text)
}
