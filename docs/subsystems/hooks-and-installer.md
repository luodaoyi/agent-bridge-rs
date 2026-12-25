# Hooks and Dual-Host Installer

> 核心源码：[src/hooks.rs](../../src/hooks.rs)、[src/install.rs](../../src/install.rs)、[hooks/](../../hooks/windows/agent-bridge-codex.json)、[plugin.json](../../plugin.json)、[SKILL.md](../../SKILL.md)、[skills/codex-worker/SKILL.md](../../skills/codex-worker/SKILL.md)、[skills/pi-worker/SKILL.md](../../skills/pi-worker/SKILL.md)

## 职责与边界

- [src/hooks.rs](../../src/hooks.rs)：管理 Codex（8 事件）的 Hook 注册、状态巡检、安全卸载及 `__hook` 标准输入事件解析转发。
- [src/install.rs](../../src/install.rs)：根据目标（`all` / `codex` / `agy`）将单份全局二进制部署到 `AGENT_BRIDGE_HOME/bin/`（默认 `~/.agent-bridge/bin/`），分发轻量化 Codex Skill（`~/.agents/skills/agent-bridge/`）、Antigravity 原生插件（`~/.gemini/config/plugins/agent-bridge/`）及 Codex Hooks，并执行字节级幂等更新比较（若检测到旧版宿主目录内的二进制副本，仅在 `status install` 中报告而不擅自删除）。

## 核心不变量

1. **Codex `~/.codex/hooks.json` 无损合并**：
   - `install_at` / `uninstall_at` 只识别并增删命令体（含 Windows PowerShell UTF-16LE `-EncodedCommand` 解码后）包含 `__hook --worker codex` 的托管条目。
   - 用户原有条目（例如 `rtk hook codex`）必须原样保留；卸载仅移除本工具托管条目并在 matcher 空后清理空数组。
   - Codex Hook handler 不得写入额外 `"env"` 字段，确保兼容 Codex CLI schema 校验。
2. **旧版 `grok-bridge.json` 只提醒不删除**：
   - 仅检查 `$GROK_HOME/hooks/grok-bridge.json` 是否存在，在安装结果、TUI 提示与 `doctor` JSON（`legacy_grok_bridge_path`）中提醒用户手动删除，不自动删改。
3. **单一全局 Hook 二进制**：
   - `hooks` 命令统一指向 `paths.global_binary`（`AGENT_BRIDGE_HOME/bin/`）。`status()` 与 `apply_from()` 保持完全一致。

## Worker 集成边界

核心 Worker 为 Codex、Pi、OpenCode、AGY、DSH。AGY 插件仅分发 `skills/{codex,pi}-worker/SKILL.md`。Pi 只在会话启动时物化私有 `-e` 扩展，不读写 `~/.pi/`；OpenCode、AGY、DSH 采用单次 headless JSON/JSONL，不安装 Worker Hooks。安装器不安装 Worker CLI，目标仍为 `all` / `codex` / `agy`。

## 验证命令

```sh
cargo test --locked hooks::
cargo test --locked install::
```
