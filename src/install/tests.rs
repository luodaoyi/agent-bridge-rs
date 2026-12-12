use super::paths::{binary_name, current_platform_dir};
use super::*;
use std::fs;

fn test_paths(root: &Path) -> Paths {
    let platform = current_platform_dir();
    let codex_skill_root = root.join(".agents/skills/agent-bridge");
    let agy_plugin_root = root.join(".gemini/config/plugins/agent-bridge");
    Paths {
        global_binary: root.join(".agent-bridge/bin").join(binary_name()),
        global_version_binary: root
            .join(".agent-bridge/versions")
            .join(env!("CARGO_PKG_VERSION"))
            .join(binary_name()),
        legacy_codex_binary: codex_skill_root
            .join("bin")
            .join(platform)
            .join(binary_name()),
        codex_skill_root,
        legacy_agy_binary: agy_plugin_root
            .join("bin")
            .join(platform)
            .join(binary_name()),
        agy_plugin_root,
        grok_hooks_file: root.join(".grok/hooks/agent-bridge.json"),
        codex_hooks_file: root.join(".codex/hooks.json"),
        legacy_grok_hooks_file: root.join(".grok/hooks/grok-bridge.json"),
    }
}

#[test]
fn installs_codex_skill_agy_plugin_and_dual_hooks_idempotently() -> Result<()> {
    let directory = tempfile::tempdir().unwrap();
    let paths = test_paths(directory.path());

    // Pre-seed user's foreign Codex hook and a legacy grok-bridge.json
    fs::create_dir_all(paths.codex_hooks_file.parent().unwrap()).unwrap();
    fs::write(
        &paths.codex_hooks_file,
        r#"{"hooks":{"PreToolUse":[{"matcher":"Bash","hooks":[{"type":"command","command":"rtk hook codex"}]}]}}"#,
    )
    .unwrap();
    fs::create_dir_all(paths.legacy_grok_hooks_file.parent().unwrap()).unwrap();
    fs::write(&paths.legacy_grok_hooks_file, b"{}").unwrap();

    let source = directory.path().join("source.exe");
    fs::write(&source, b"native-binary").unwrap();

    let applied = apply_from(&source, &paths, InstallTarget::All).unwrap();
    assert_eq!(applied.global_binary, paths.global_binary);
    assert_eq!(applied.global_version_binary, paths.global_version_binary);
    assert!(!applied.pending_switch);
    assert!(applied.legacy_binaries.is_empty());
    assert_eq!(
        applied.legacy_grok_bridge_reminder.as_ref(),
        Some(&paths.legacy_grok_hooks_file)
    );
    // Legacy file must NOT be auto-deleted.
    assert!(paths.legacy_grok_hooks_file.exists());

    assert_eq!(fs::read(&paths.global_binary)?, b"native-binary");
    assert_eq!(fs::read(&paths.global_version_binary)?, b"native-binary");
    assert!(!paths.codex_skill_root.join("bin").exists());
    assert!(!paths.agy_plugin_root.join("bin").exists());
    assert!(paths.codex_skill_root.join("SKILL.md").is_file());
    assert!(paths.codex_skill_root.join("agents/openai.yaml").is_file());
    assert!(paths.agy_plugin_root.join("plugin.json").is_file());
    assert!(paths.agy_plugin_root.join("hooks.json").is_file());
    assert!(paths.agy_plugin_root.join("rules/AGENTS.md").is_file());
    assert!(
        paths
            .agy_plugin_root
            .join("skills/codex-worker/SKILL.md")
            .is_file()
    );
    assert!(
        paths
            .agy_plugin_root
            .join("skills/grok-worker/SKILL.md")
            .is_file()
    );

    let status_result = status(&paths).unwrap();
    assert_eq!(status_result.global_binary, paths.global_binary);
    assert!(status_result.binary_installed);
    assert!(status_result.codex_skill_installed);
    assert!(status_result.agy_plugin_installed);
    assert!(status_result.grok_hooks_configured);
    assert!(status_result.codex_hooks_configured);
    assert!(status_result.agy_guard_configured);
    assert!(status_result.codex_guard_configured);
    assert!(status_result.legacy_grok_bridge_path.is_some());

    // Foreign rtk hook and managed Codex guard must coexist.
    let codex_hooks_content = fs::read_to_string(&paths.codex_hooks_file).unwrap();
    assert!(codex_hooks_content.contains("rtk hook codex"));
    assert!(codex_hooks_content.contains("__guard --host codex"));

    // Second apply is idempotent.
    let first_codex_hooks = fs::read(&paths.codex_hooks_file).unwrap();
    let first_grok_hooks = fs::read(&paths.grok_hooks_file).unwrap();
    apply_from(&source, &paths, InstallTarget::All).unwrap();
    assert_eq!(
        fs::read(&paths.codex_hooks_file).unwrap(),
        first_codex_hooks
    );
    assert_eq!(fs::read(&paths.grok_hooks_file).unwrap(), first_grok_hooks);

    // Uninstall removes only managed hooks/guards and leaves rtk hook intact.
    assert!(uninstall_from(&paths, InstallTarget::All).unwrap());
    let after = fs::read_to_string(&paths.codex_hooks_file).unwrap();
    assert!(after.contains("rtk hook codex"));
    assert!(!after.contains("__guard --host codex"));
    assert!(!paths.agy_plugin_root.join("hooks.json").exists());
    Ok(())
}

#[test]
fn byte_compare_detects_updates() -> Result<()> {
    let directory = tempfile::tempdir()?;
    let paths = test_paths(directory.path());

    let source_v1 = directory.path().join("v1.exe");
    let source_v2 = directory.path().join("v2.exe");
    fs::write(&source_v1, b"version-1")?;
    fs::write(&source_v2, b"version-2-different")?;

    apply_from(&source_v1, &paths, InstallTarget::Codex)?;
    assert!(!same_file_contents(&source_v2, &paths.global_binary)?);
    assert!(!paths.agy_plugin_root.exists());
    assert!(paths.codex_hooks_file.is_file());
    assert!(status(&paths)?.codex_guard_configured);
    let grok = fs::read(&paths.grok_hooks_file)?;

    apply_from(&source_v2, &paths, InstallTarget::Agy)?;
    assert_eq!(fs::read(&paths.grok_hooks_file)?, grok);
    assert_eq!(fs::read(&paths.global_binary)?, b"version-2-different");
    assert_eq!(
        fs::read(&paths.global_version_binary)?,
        b"version-2-different"
    );
    assert!(status(&paths)?.hooks_configured());
    Ok(())
}

#[test]
fn legacy_host_binaries_are_reported_and_left_untouched() -> Result<()> {
    let directory = tempfile::tempdir()?;
    let paths = test_paths(directory.path());
    let legacy = [
        paths.legacy_codex_binary.as_path(),
        paths.legacy_agy_binary.as_path(),
    ];
    for path in legacy {
        fs::create_dir_all(path.parent().context("missing bin directory")?)?;
        fs::write(path, b"legacy")?;
    }
    assert!(!status(&paths)?.binary_installed);
    let source = directory.path().join("source");
    fs::write(&source, b"new")?;
    let applied = apply_from(&source, &paths, InstallTarget::All)?;
    assert_eq!(applied.legacy_binaries, legacy);
    assert_eq!(status(&paths)?.legacy_binaries, legacy);
    for path in legacy {
        assert_eq!(fs::read(path)?, b"legacy");
    }
    Ok(())
}

#[cfg(windows)]
#[test]
fn locked_global_keeps_version_until_retry() -> Result<()> {
    use std::os::windows::fs::OpenOptionsExt;

    let directory = tempfile::tempdir()?;
    let paths = test_paths(directory.path());
    let source = directory.path().join("source");
    fs::write(&source, b"old")?;
    apply_from(&source, &paths, InstallTarget::All)?;
    let lock = fs::OpenOptions::new()
        .read(true)
        .share_mode(1)
        .open(&paths.global_binary)?;
    fs::write(&source, b"new")?;
    let applied = apply_from(&source, &paths, InstallTarget::All)?;
    assert!(applied.pending_switch);
    assert!(status(&paths)?.pending_switch);
    assert_eq!(fs::read(&paths.global_binary)?, b"old");
    assert_eq!(fs::read(&paths.global_version_binary)?, b"new");
    drop(lock);
    let retried = apply_from(&paths.global_version_binary, &paths, InstallTarget::All)?;
    assert!(!retried.pending_switch);
    assert_eq!(fs::read(&paths.global_binary)?, b"new");
    Ok(())
}
