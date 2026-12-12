# Migrating from `0.10.x` to `0.11.0+`

`v0.11.0` shifts `agent-bridge` from host-local binary copies and per-session `server run` loops to a **single global install** (`~/.agent-bridge/`), **on-demand persistent Runtime**, and **progress-based 300s stall timeouts**.

## What Changed

| Area | `0.10.x` | `0.11.0+` |
| --- | --- | --- |
| **Binary layout** | Separate binary copies under `~/.agents/skills/agent-bridge/bin/` and `~/.gemini/config/plugins/agent-bridge/bin/` | Single canonical binary in `AGENT_BRIDGE_HOME/bin/` (`~/.agent-bridge/bin/`) |
| **Runtime lifecycle** | Often restarted or launched per-session via background `server run` | One persistent global Runtime started on demand; upgrades only when idle or via WebUI **Restart** |
| **Wait timeouts** | Fixed wall-clock `--timeout-ms` defaults (e.g. `300000`) | Default `300s` progress-based stall timeout (`--stall-timeout-ms`), plus `--no-timeout` |
| **Lease / orphan defaults** | `120s` lease / `600s` orphan grace | `600s` lease / `1800s` orphan grace |

## Step-by-Step Upgrade (Without Interrupting Active Sessions)

1. **Install the updated CLI package**:

   ```bash
   pnpm add -g agent-bridge-rs@latest
   # or: npm install -g @asural/agent-bridge@latest
   ```

2. **Refresh global binary, host manifests, and hooks**:

   ```bash
   agent-bridge install
   ```

   `agent-bridge install` writes the new binary to `~/.agent-bridge/bin/`, updates `~/.agents/skills/agent-bridge/` and `~/.gemini/config/plugins/agent-bridge/`, and merges hooks without touching your existing third-party hooks (such as `rtk hook codex`). Existing host-local legacy binaries (if any) are preserved rather than auto-deleted and are reported by `agent-bridge status install`.

3. **Upgrade the persistent Runtime safely**:
   - If **no workers are running**, the next CLI call (or `agent-bridge server start`) automatically brings up the new Runtime version.
   - If **workers are currently active**, your existing sessions stay untouched and continue running on the old Runtime until idle. Once your active work finishes:
     - Click **Restart** in the WebUI (`http://127.0.0.1:47654`), **or**
     - Run `agent-bridge server restart` from your terminal.

4. **Verify installation and runtime health**:

   ```bash
   agent-bridge --version
   agent-bridge status install
   agent-bridge server status
   agent-bridge doctor --worker all
   ```

## Cleaning Up Old Host-Local Binaries

`agent-bridge install` stops deploying new binaries into `~/.agents/skills/agent-bridge/bin/` and `~/.gemini/config/plugins/agent-bridge/bin/`, while preserving any pre-existing host-local executables and listing them in `agent-bridge status install` (`legacy_binaries`). Once any custom scripts or pinned callers have switched to `agent-bridge` (or `~/.agent-bridge/bin/`), you can delete those legacy `bin/` subdirectories manually.
