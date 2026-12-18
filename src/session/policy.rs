use std::{
    fs,
    path::{Path, PathBuf},
};

use anyhow::{Context, Result, bail};
use serde_json::Value;

use super::{canonical_directory, normalize_platform_path};

/// Controller-owned Pi role policy frozen when the restricted session is created.
/// The acknowledgement must match these frozen values and this session's UUID.
#[derive(Clone)]
pub(crate) struct PiPolicy {
    path: PathBuf,
    session_id: String,
    role: String,
    root: PathBuf,
}

impl PiPolicy {
    pub(crate) fn load(path: &Path, cwd: &Path, session_id: &str) -> Result<Self> {
        let path = normalize_platform_path(
            path.canonicalize()
                .with_context(|| format!("invalid Pi policy path {}", path.display()))?,
        );
        let metadata = fs::metadata(&path)
            .with_context(|| format!("failed to inspect Pi policy {}", path.display()))?;
        if !metadata.is_file() {
            bail!("Pi policy path is not a regular file: {}", path.display());
        }
        if fs::symlink_metadata(ready_path(&path)).is_ok() {
            bail!(
                "stale Pi policy acknowledgement already exists for {}; use a unique policy path per session",
                path.display()
            );
        }
        let text = fs::read_to_string(&path)
            .with_context(|| format!("failed to read Pi policy {}", path.display()))?;
        let value: Value = serde_json::from_str(&text).context("invalid Pi policy JSON")?;
        let object = value
            .as_object()
            .context("Pi policy must be a JSON object")?;
        let version = object
            .get("version")
            .and_then(Value::as_u64)
            .context("Pi policy version must be 1")?;
        if version != 1 {
            bail!("Pi policy version must be 1");
        }
        let role = object
            .get("role")
            .and_then(Value::as_str)
            .filter(|role| matches!(*role, "auditor" | "implementer"))
            .context("Pi policy role must be auditor or implementer")?
            .to_owned();
        let root_text = object
            .get("root")
            .and_then(Value::as_str)
            .context("Pi policy root must be a string")?;
        if !Path::new(root_text).is_absolute() {
            bail!("Pi policy root must be absolute");
        }
        let root = canonical_directory(Path::new(root_text)).context("invalid Pi policy root")?;
        if root != cwd {
            bail!("Pi policy root does not match the session working directory");
        }
        if path.starts_with(&root) {
            bail!("Pi policy must be outside the session root");
        }
        validate_patterns(object.get("read"), "read", true)?;
        let write_count = validate_patterns(object.get("write"), "write", false)?;
        if role == "auditor" && write_count != 0 {
            bail!("auditor Pi policy must not allow writes");
        }
        Ok(Self {
            path,
            session_id: session_id.to_owned(),
            role,
            root,
        })
    }

    pub(crate) fn path(&self) -> &Path {
        &self.path
    }

    pub(crate) fn verify_ready(&self) -> Result<()> {
        let ready = ready_path(&self.path);
        let metadata = fs::symlink_metadata(&ready)
            .with_context(|| format!("missing Pi policy acknowledgement: {}", ready.display()))?;
        if metadata.file_type().is_symlink() || !metadata.is_file() {
            bail!(
                "malformed Pi policy acknowledgement: not a regular file: {}",
                ready.display()
            );
        }
        let text = fs::read_to_string(&ready)
            .with_context(|| format!("malformed Pi policy acknowledgement: {}", ready.display()))?;
        let value: Value = serde_json::from_str(&text)
            .with_context(|| format!("malformed Pi policy acknowledgement: {}", ready.display()))?;
        let object = value
            .as_object()
            .context("malformed Pi policy acknowledgement: JSON object required")?;
        let version = object
            .get("version")
            .and_then(Value::as_u64)
            .context("malformed Pi policy acknowledgement: version must be 1")?;
        if version != 1 {
            bail!("Pi policy acknowledgement version mismatch");
        }
        let session = object
            .get("session")
            .and_then(Value::as_str)
            .filter(|value| !value.is_empty())
            .context("malformed Pi policy acknowledgement: session must be a string")?;
        if session != self.session_id {
            bail!("stale Pi policy acknowledgement: session mismatch");
        }
        let role = object
            .get("role")
            .and_then(Value::as_str)
            .context("malformed Pi policy acknowledgement: role must be a string")?;
        if role != self.role {
            bail!("Pi policy acknowledgement role mismatch");
        }
        let root = object
            .get("root")
            .and_then(Value::as_str)
            .context("malformed Pi policy acknowledgement: root must be a string")?;
        if !Path::new(root).is_absolute() {
            bail!("malformed Pi policy acknowledgement: root must be absolute");
        }
        let root = canonical_directory(Path::new(root))
            .context("malformed Pi policy acknowledgement: invalid root")?;
        if root != self.root {
            bail!("Pi policy acknowledgement root mismatch");
        }
        Ok(())
    }
}

fn ready_path(policy: &Path) -> PathBuf {
    let mut path = policy.as_os_str().to_os_string();
    path.push(".ready");
    PathBuf::from(path)
}

fn validate_patterns(value: Option<&Value>, field: &str, require_nonempty: bool) -> Result<usize> {
    let items = value
        .and_then(Value::as_array)
        .with_context(|| format!("Pi policy {field} must be an array of scoped paths"))?;
    if require_nonempty && items.is_empty() {
        bail!("Pi policy {field} scopes must not be empty");
    }
    for item in items {
        let Some(pattern) = item.as_str() else {
            bail!("Pi policy {field} scopes must be strings");
        };
        if pattern.is_empty()
            || pattern.contains('\\')
            || pattern.contains(':')
            || pattern.starts_with('/')
            || pattern
                .split('/')
                .any(|part| part.is_empty() || part == "." || part == "..")
        {
            bail!("Pi policy {field} scopes must be relative POSIX paths");
        }
    }
    Ok(items.len())
}
