# Pi 会话与完整报告

本模块通过既有 Runtime 提供受限 Pi 请求、分页报告、有限恢复与持久化接口。主会话使用下面的模块 API；任务阶段和命令入口由 #97 集成。调用前需要 #92 的受限启动与输入检查能力，以及 #93 的独立验证。

## 模块拆分

- [bridge.mjs](../scripts/audit-controller/bridge.mjs)：控制器 `createBridgeController`、请求准备、状态机与导出。
- [bridge-protocol.mjs](../scripts/audit-controller/bridge-protocol.mjs)：ready ack 校验、`output` 分页收集、结构化报告校验。
- [bridge-session.mjs](../scripts/audit-controller/bridge-session.mjs)：策略文件与 ready 握手、会话重连、等待/取回/裁决前置步骤、仅关闭自有会话。
- [bridge-support.mjs](../scripts/audit-controller/bridge-support.mjs)：CLI 传输与版本匹配、默认任务持久化适配器、配置/限制校验。

## Runtime CLI 复用与调用

生产传输由 `createCliTransport({ bin })` 提供，只以参数数组 `spawn(bin, args, { shell: false })` 调用与运行中服务版本一致的既有 Runtime CLI；`verifyRuntimeVersion` 同时执行 `--version` 和 `server status`，任何两者版本不一致（如 CLI 0.12.0 对服务 0.12.1）都会在派发前返回 `runtime_incompatible`。

控制器只使用既有命令：`server status`、`create`、`send`、`wait`、`output`、`show`、`list`、`close`。不启动新的会话平台或守护进程，也不调用 Codex CLI。

`create` 固定参数为：

```text
create --worker pi --cwd <canonical replica> --model <resolved model selector> --owner bridge:<unique policy token> --pi-policy <unique policy path> --pi-create-instance <runtime instance>
```

不传 `--prompt`，不传 `--sandbox`。角色模型必须来自传入配置的 `roles.<role>.model`，缺失时返回 `configuration_error` / `missing_role_model`，不静默回退或换模型。模型选择器保留配置原文（含模型内部冒号）；只识别 Pi 已知的末尾思考后缀 `off|minimal|low|medium|high|xhigh|max`。若配置 `roles.<role>.reasoning`：模型无已知后缀时追加 `:<reasoning>`，已有相同后缀时保留原选择器，已有不同后缀时在派发前拒绝为 `reasoning_model_conflict`，未知 reasoning 值拒绝为 `invalid_role_reasoning`。请求状态记录 `configuredModel`、实际传给 `--model` 的解析后 `model` 与生效 `reasoning`，采纳结果也返回实际 `model` / `reasoning`。

## 受限 Pi 与 ready 握手

策略文件位于控制器受保护目录（默认 `tasks/<taskId>/bridge-policies`），在隔离副本根目录之外，路径按请求唯一生成。`auditor` 策略拒绝非空写范围；实现者写入范围由策略 JSON 进入既有 Runtime/Hook 校验。

创建会话后、发送任何提示前，控制器轮询相邻的 `<policy>.ready`，要求普通文件且 JSON 满足 `version: 1`、规范 UUID `session`、匹配 `role` 与规范化副本 `root`，并拒绝跨逻辑请求重复的 session。缺失、超时、错误角色/根目录、非 UUID 或重复 ack 都不会触发 `send`。Runtime #92 会在内部校验该 ready UUID 与实际 provider session UUID 一致；当前 create/SessionState 响应不独立暴露 provider UUID，控制器无法自行推导该 UUID 做二次比对，因此控制器侧负责文件结构、版本、角色、根目录、UUID 格式与跨请求唯一性，UUID 匹配由 Runtime #92 保证。

## 持久化与集成

默认适配器由 `createTaskBridgePersistence({ stateDir, taskId })` 创建，复用现有 `store.mjs` 的 `acquireLock` / `readJsonStrict` / `writeJsonAtomic` 与既有 `task-<taskId>.lock`，记录写到 `tasks/<taskId>/bridge-state.json`。**不**使用或改写 `tasks.mjs` 的 `intent.json`，因为现有 `resumeTask` 会删除该文件。

也可注入显式适配器：

```js
const persistence = {
  policyDir: '<controller-owned dir outside replica>',
  read() { /* return cloned {version:1, taskId, requests:{...}} */ },
  update(mutator) { /* lock, read, mutate, atomic write, return result */ },
};
```

`config.policyDir` 可覆盖 `persistence.policyDir`。控制器在外部效果前先写入 `prepared`，创建前写入 `creating`，发送前写入 `sending` 与完整请求内容，取回每页后写入集合检查点，取得完整报告后先写 `report_ready`，最后以一次原子状态转移设置 `adopted: true`。

同一请求在任一时刻只允许一个调用方运行控制器。独立的请求锁覆盖 Runtime 调用、恢复和持久化，但不会阻塞其他请求；已有活动调用时，续跑和显式关闭立即返回 `request_busy`，不派发、关闭或扣减恢复预算。进程异常退出后，沿用任务锁机制：经过 60 秒保护期且记录中的 PID 已不存在时，下一次续跑可接管原请求。等待期间仍使用原有停滞与绝对时限。

恢复行为：

- `creating` 首次调用前绑定 Runtime 实例和请求唯一的策略路径；同一实例续跑用原参数和原路径重试，Runtime 返回已登记的会话，不重复启动。不同任务即使使用相同逻辑请求 ID 也不会共用 owner。旧记录没有实例绑定，或实例已变化时，返回 `incomplete` / `communication_error` / `create_outcome_unknown`，不重发也不按旧 owner 认领。关闭的会话不复活；同一 Runtime 生命周期内回执满时拒绝新的受保护创建，不丢弃旧回执。
- `sending` 表示提示可能已发送，恢复直接进入等待/取回，不重发。
- `report_ready` 已有完整原始报告时，重启后只重新校验并采纳，不再访问 worker；后续重复调用返回既有报告且不重复采纳。报告校验失败按 `invalid_report` / `report_validation` 终止为 `failed` 并关闭自有会话，不会停留在 `report_ready`。
- 失败请求的幂等重试返回缓存的终态结果，并保留请求标识、会话标识与关闭原因。
- 状态文件损坏返回 `state_error` / `corrupted_state`，不当作空任务重新派发。

## 分页取回与结构化报告

只调用 `output --session <id> --turn <exact numeric turn> --offset <n> --limit <n>`，不传 `latest`；新建受限会话的默认轮次为 1，也可由请求参数指定精确数字轮次。每页必须匹配：请求 session、精确 turn、`source: "pi_turn_transcript"`、预期 offset、`next_offset - offset == UTF-8 字节数`、固定 `total_bytes`、`eof == (next_offset == total_bytes)`。拒绝空页、重复/错位页、无进展页、截断页、错轮/错会话、非法 UTF-16 代理项和超限页。只有到达 `eof` 且累计字节等于 `total_bytes` 才视为传输完成；空报告仍拒绝。

传输完成不等于有效审计报告。报告必须是明确起止标记包围的 JSON，且 `schemaVersion: 1`、`kind: "bridge_report"`，`requestId` / `snapshotId` / `role` 与请求完全一致，`status` 为 `completed|blocked|failed`，`summary` 非空，`findings` 为带 `id` / `severity` / `summary` 的数组。结束标记后出现任何非空白内容、缺少结束标记、旧请求/旧快照报告均拒绝。

```text
<<<AGENT_BRIDGE_REPORT_BEGIN>>>
{
  "schemaVersion": 1,
  "kind": "bridge_report",
  "requestId": "req-1",
  "snapshotId": "snap-1",
  "role": "auditor",
  "status": "completed",
  "summary": "审计摘要",
  "findings": [
    { "id": "F1", "severity": "medium", "summary": "发现摘要" }
  ]
}
<<<AGENT_BRIDGE_REPORT_END>>>
```

## 等待上限、恢复与关闭

- 恢复次数硬上限为 2（`limits.maxRecoveries` 最大只能为 2），覆盖创建、等待、取回中的通信异常/运行时重启；耗尽返回 `incomplete` / `communication_error` / `recovery_exhausted`。
- 等待同时受绝对时限 `absoluteLimitMs` 与停滞时限 `stallLimitMs` 约束。停滞计时只由真实 `wait.progress_revision` 增长重置；使用 Runtime 返回的 `since_last_progress_ms` 从响应接收时刻回推，未返回该字段时以接收时刻为准；终端重绘/重复 revision 不视为进展。
- Worker 退出、运行时重启、等待超时/停滞与通信错误返回 `incomplete` 且 `codeRejection: false`、`noBenefit: false`，不会被计入代码拒绝或无收益轮次；无效报告/协议页返回 `invalid_report`，同样不计代码裁决或收益轮次。
- 关闭前通过 `show` 核对会话句柄与 `owner`，只对控制器自己创建且 owner 匹配的会话执行 `close`；owner 不一致、未持有或已关闭的会话不关闭。

## 调用示例

```js
import {
  createBridgeController,
  createCliTransport,
  createTaskBridgePersistence,
} from './scripts/audit-controller/bridge.mjs';

const persistence = createTaskBridgePersistence({ stateDir, taskId });
const controller = createBridgeController({
  transport: createCliTransport({ bin: process.env.AGENT_BRIDGE_BIN }),
  persistence,
  config: {
    roles: {
      auditor: { model: 'provider/resolved-auditor', reasoning: 'low' }, // resolved --model: provider/resolved-auditor:low
      implementer: { model: resolvedImplementerModel },
    },
    limits: {
      absoluteLimitMs: 120000,
      stallLimitMs: 30000,
      waitSliceMs: 5000,
      readyTimeoutMs: 5000,
      pageLimit: 16384,
    },
  },
});

const result = await controller.executeRequest({
  requestId: 'req-1',
  role: 'auditor',
  snapshotId: task.currentSnapshotId,
  cwd: task.replicaDir,
  read: task.scope.readPaths,
  write: [],
  turn: 1,
  prompt: '请按约定报告格式完成只读审计。',
});
```

调度器接入后请保留上述调用返回的分类字段；`state_error` / `runtime_incompatible` / `configuration_error` 不进入代码修补预算。失败时可调用 `controller.closeOwnedSession(requestId)` 清理自有会话。运行记录位于任务目录的 `bridge-state.json`、`bridge-policies/` 与既有锁文件，任务清理时可按任务目录一并回收。

## 离线验证

真实 Pi 冒烟需要显式启用，模型从配置文件的 auditor 字段读取：

```sh
node scripts/audit-controller-smoke.mjs --run-live <absolute-candidate-binary> <role-models.json> <new-evidence-directory>
```

探针创建临时样例任务和隔离的测试 Runtime，要求读取随机样例内容、取回多页中文结构化报告、只采纳同一逻辑请求一次，并核实自有会话已被移除、目标文件未变。证据和 Pi 会话保存在指定目录，不写入用户全局配置。Windows / Pi 1.10.0 已运行此路径；默认离线测试不调用真实模型。异常恢复与故障注入仍需分别查看离线测试证据，不能由一次成功冒烟推断全部真实故障路径通过。

确定性离线测试使用受控外部协议替身，不调用真实模型或 Pi：

```sh
node --test test/audit-bridge.test.js
```

覆盖中文跨 UTF-8 边界多页、重复/错轮/错页/空页/截断、缺少结束标记与旧报告、模型配置缺失、模型内部冒号与已知思考后缀追加/保留/冲突/非法值拒绝、实际 create `--model` 参数、ready ack 缺失/错误/重复、外部效果前持久化、创建后与发送中恢复、worker 退出、运行时重启前后、恢复上限 2、仅真实 progress_revision 重置停滞（终端重绘无效）、绝对时限、仅关闭自有会话、CLI/服务版本不匹配、默认任务状态文件与损坏状态，以及生产传输参数数组/禁用 shell。

同一 Runtime 实例最多保留 4096 个成功的受限创建回执，关闭会话不会释放名额。达到上限时仅拒绝新的受限创建；已知回执和普通创建不受影响。先完成现有任务，再由维护者有序重启空闲 Runtime；旧实例的未决请求必须保留不确定状态，不跨实例重试。禁止驱逐回执后继续接受旧请求。


Linux 的 CI 另使用固定版本的真实 Pi CLI 和本地确定性流式端点，调用同一个 smoke 入口：
`node scripts/audit-controller-local-pi-smoke.mjs --bridge <binary> <pi> <new-evidence-directory>`。
它只用临时夹具、无需外部模型或密钥，检查真实只读工具、中文报告的分页取回、续跑复用与会话关闭；不证明模型推理质量或线上服务可用性。
