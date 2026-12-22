use std::{
    env,
    path::{Path, PathBuf},
    str::FromStr,
};

use anyhow::{Context, Result, bail};
use serde::Serialize;

use crate::{hooks, protocol::WorkerKind};

#[cfg(test)]
mod tests;

mod assets;
mod executable;
mod paths;
use assets::{extract_agy_plugin_files, extract_codex_skill_files};
pub(crate) use executable::install_binary;
use executable::same_file_contents;
pub use paths::Paths;

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum InstallTarget {
    All,
    Codex,
    Agy,
}

impl FromStr for InstallTarget {
    type Err = anyhow::Error;

    fn from_str(value: &str) -> Result<Self> {
        match value.trim().to_ascii_lowercase().as_str() {
            "all" => Ok(Self::All),
            "codex" => Ok(Self::Codex),
            "agy" | "antigravity" => Ok(Self::Agy),
            other => {
                bail!("unsupported install target: {other}; expected 'all', 'codex', or 'agy'")
            }
        }
    }
}

#[derive(Clone, Debug, Eq, PartialEq, Serialize)]
pub struct InstallationStatus {
    pub global_binary: PathBuf,
    pub global_version_binary: PathBuf,
    pub pending_switch: bool,
    pub legacy_binaries: Vec<PathBuf>,
    pub binary_installed: bool,
    pub binary_current: bool,
    pub codex_skill_installed: bool,
    pub agy_plugin_installed: bool,
    pub codex_hooks_configured: bool,
}

impl InstallationStatus {
    pub fn hooks_configured(&self) -> bool {
        self.codex_hooks_configured
    }

    pub fn display(&self) -> &'static str {
        if self.pending_switch {
            "新版本待切换，请停止运行中的服务后用新版本重新安装"
        } else if self.binary_current
            && self.codex_skill_installed
            && self.agy_plugin_installed
            && self.hooks_configured()
        {
            "已安装且为最新版本"
        } else if self.binary_installed && self.codex_hooks_configured {
            "部分已配置或需要更新"
        } else if self.binary_installed {
            "二进制已安装，但 Hooks 未完整配置"
        } else {
            "未安装"
        }
    }
}

#[derive(Debug, Serialize)]
pub struct ApplyResult {
    pub global_binary: PathBuf,
    pub global_version_binary: PathBuf,
    pub pending_switch: bool,
    pub legacy_binaries: Vec<PathBuf>,
    pub codex_skill_root: Option<PathBuf>,
    pub agy_plugin_root: Option<PathBuf>,
    pub codex_hooks: Option<PathBuf>,
}

impl ApplyResult {
    pub fn display(&self) -> String {
        let mut parts = vec![format!("全局程序 {}", self.global_binary.display())];
        if self.pending_switch {
            parts.push(format!(
                "全局程序被占用或拒绝替换，版本 {} 待切换，请停止服务并检查权限后用新版本重新安装",
                self.global_version_binary.display()
            ));
        }
        for legacy in &self.legacy_binaries {
            parts.push(format!("提示：保留了旧版宿主程序 {}", legacy.display()));
        }
        if let Some(root) = &self.codex_skill_root {
            parts.push(format!("Codex Skill {}", root.display()));
        }
        if let Some(root) = &self.agy_plugin_root {
            parts.push(format!("AGY Plugin {}", root.display()));
        }
        if let Some(hooks) = &self.codex_hooks {
            parts.push(format!("Codex Hooks {}", hooks.display()));
        }
        parts.join("；")
    }
}

pub fn apply(target: InstallTarget) -> Result<ApplyResult> {
    let source = env::current_exe().context("无法定位当前 EXE")?;
    let paths = Paths::discover()?;
    apply_from(&source, &paths, target)
}

pub fn apply_from(source: &Path, paths: &Paths, target: InstallTarget) -> Result<ApplyResult> {
    let pending_switch = install_binary(source, paths)?;
    let install_codex = matches!(target, InstallTarget::All | InstallTarget::Codex);
    let install_agy = matches!(target, InstallTarget::All | InstallTarget::Agy);

    if install_codex {
        extract_codex_skill_files(&paths.codex_skill_root)?;
    }

    if install_agy {
        extract_agy_plugin_files(&paths.agy_plugin_root)?;
    }

    let hook_binary = &paths.global_binary;
    if install_agy {
        let codex_hook_status =
            hooks::install_at_path(WorkerKind::Codex, hook_binary, &paths.codex_hooks_file)?;
        if !codex_hook_status.installed {
            bail!("Codex Hooks 安装失败");
        }
    }

    Ok(ApplyResult {
        global_binary: paths.global_binary.clone(),
        global_version_binary: paths.global_version_binary.clone(),
        pending_switch,
        legacy_binaries: paths.legacy_binaries(),
        codex_skill_root: install_codex.then(|| paths.codex_skill_root.clone()),
        agy_plugin_root: install_agy.then(|| paths.agy_plugin_root.clone()),
        codex_hooks: install_agy.then(|| paths.codex_hooks_file.clone()),
    })
}

pub fn status(paths: &Paths) -> Result<InstallationStatus> {
    let binary_installed = paths.global_binary.is_file();
    let current_exe = env::current_exe().context("无法定位当前 EXE")?;
    let binary_current =
        binary_installed && same_file_contents(&current_exe, &paths.global_binary)?;
    let pending_switch = binary_installed
        && paths.global_version_binary.is_file()
        && !same_file_contents(&paths.global_binary, &paths.global_version_binary)?;

    let codex_skill_installed = paths.codex_skill_root.join("SKILL.md").is_file();
    let agy_plugin_installed = paths.agy_plugin_root.join("plugin.json").is_file()
        && paths
            .agy_plugin_root
            .join("skills/codex-worker/SKILL.md")
            .is_file();

    let codex_hooks_status = hooks::status_at_path(
        WorkerKind::Codex,
        &paths.global_binary,
        &paths.codex_hooks_file,
    )?;

    Ok(InstallationStatus {
        global_binary: paths.global_binary.clone(),
        global_version_binary: paths.global_version_binary.clone(),
        pending_switch,
        legacy_binaries: paths.legacy_binaries(),
        binary_installed,
        binary_current,
        codex_skill_installed,
        agy_plugin_installed,
        codex_hooks_configured: codex_hooks_status.installed,
    })
}

pub fn uninstall(target: InstallTarget) -> Result<bool> {
    let paths = Paths::discover()?;
    uninstall_from(&paths, target)
}

pub fn uninstall_from(paths: &Paths, target: InstallTarget) -> Result<bool> {
    let mut changed = false;
    if matches!(target, InstallTarget::All | InstallTarget::Agy) {
        let codex_status = hooks::uninstall_at_path(
            WorkerKind::Codex,
            &paths.global_binary,
            &paths.codex_hooks_file,
        )?;
        changed |= codex_status.changed;
    }
    Ok(changed)
}
