# 审计控制器独立行为验证

本模块提供冻结契约、受限执行和快照绑定的独立行为验证。主会话通过模块接口调用；完整命令入口与任务接受门禁由 #97 集成。行为验证需要支持文件、进程和网络权限限制的 Node 运行时，当前实测为 Node 26。运行时在实际权限探测不足时返回受阻，不能产生通过证据。

## 目标与边界

- 区分三套证据：
  1. 实现者可自由维护的开发测试；
  2. 主会话在实现前冻结、由控制器独立执行的任务验收；
  3. M4 外部盲测在三组结束后统一评分（不在本模块内）。
- 冻结验收契约位于任务目录的 `tasks/<taskId>/validation/acceptance/v<version>.json`，处于 `replica/` 之外。契约按案例 ID、契约版本、契约哈希和代码快照记录结果。
- 可信验证进程启动真实目标程序，自己读取 stdout/stderr、退出状态和每案例副作用目录，再与冻结预期逐项比较。目标 stdout 中的 `PASS` 或退出码 0 本身不构成通过；契约也不接受只断言退出码的案例。
- 每个案例使用独立子进程和独立副作用目录；目标代码通过 Node 权限模型被限制为只能读取副本和写入本案例副作用目录。验收文件、证据文件和其他任务目录不在允许列表内。
- 案例只能追加：`appendAcceptanceCases` 生成新版本，旧契约文件与旧证据保持原样，保留旧分母和逐项结果。代码变更后旧通过失效：`checkValidationPass` 会重新计算当前副本快照，并拒绝旧快照、旧契约或不完整证据。

## 模块与公开接口

新增文件：

- `scripts/audit-controller/validation.mjs`：对外导出入口。
- `scripts/audit-controller/validation-contracts.mjs`：契约校验、规范化哈希、版本链加载、冻结与追加、任务布局检查。
- `scripts/audit-controller/validation-runner.mjs`：运行案例、逐项判定、证据读写、快照绑定、通过状态检查与前后对照。
- `scripts/audit-controller/validation-runtime.mjs`：Node 权限模型探测、受限子进程执行、副作用文件安全读取。
- `test/audit-validation.test.js`：真实小程序与攻击/故障行为测试。
- `docs/audit-validation.md`：本说明。

公开函数：

- `freezeAcceptanceContract({ stateDir, taskId, cases })`：仅允许冻结版本 1；已存在时返回 `CONTRACT_EXISTS`。输出契约文件、版本、哈希与 `scope: "task-acceptance"`。
- `appendAcceptanceCases({ stateDir, taskId, newCases, execPath? })`：只追加新案例，生成 `vN+1`，校验 `parentVersion`/`parentHash` 链，保留旧版本；重复 ID 返回 `DUPLICATE_CASE_ID`。在同一验证锁内构造候选契约并执行修前完整回放，要求每个新增案例确实失败；先保存失败证据，再发布新契约。安全执行不可用、回放失败或新增案例已经通过时返回失败（如 `APPEND_REPLAY_DID_NOT_FAIL`），不发布新版本、不改写旧证据，也不需要删除契约来回滚。并发追加按完整版本顺序发布；回放进程崩溃时旧版本仍有效。
- `loadLatestContract({ stateDir, taskId })`：加载并校验完整版本链。缺文件、哈希不匹配、删除旧案例、改写历史案例或非规范化字段均判定为损坏并拒绝通过。
- `runValidation({ stateDir, taskId, execPath? })`：执行当前契约全部案例并写入 `tasks/<taskId>/validation/evidence/val-<时间戳>-<随机>.json`。结果包含 `verdict`（`PASSED`/`FAILED`）、`denominator`、`passedCount`、`failedCount`、`contractVersion`、`contractHash`、`snapshotId`、逐案例 `checks` 与运行边界说明。
- `listValidationEvidence({ stateDir, taskId })`：按文件名顺序列出全部历史证据，不覆盖旧记录。
- `checkValidationPass({ stateDir, taskId })`：只有最新证据为 `PASSED`、覆盖当前最新契约且全部案例齐全、并且当前副本快照与证据快照一致时才返回 `passed: true`；否则返回 `stale_contract`、`stale_snapshot`、`latest_validation_failed`、`evidence_incomplete` 等拒绝原因。
- `compareValidationEvidence(before, after)`：输出逐案例前后状态、原因、`improved`/`regressed`/`added` 等变化以及前后契约版本/分母。
- `probeSafeExecution()`：实际启动受限子进程验证权限模型是否生效；导出 `VALIDATION_RUNTIME_BOUNDARY` 描述边界。

## 契约格式（最小版）

每次冻结或追加至少包含一个案例：

```json
{
  "id": "C2-accept-good",
  "description": "Accept a valid identifier",
  "entry": "src/program.mjs",
  "args": [],
  "stdin": "abc_123\n",
  "timeoutMs": 2000,
  "expect": {
    "exitCode": 0,
    "stdout": "accepted\n",
    "files": {
      "out.txt": "ACCEPT:abc_123\n"
    }
  }
}
```

约束：

- `id` 唯一且匹配 `^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$`。
- `entry` 必须是副本内相对路径，拒绝绝对路径、目录穿越、`.git` 和符号链接逃逸。
- `expect` 必须至少断言 `stdout` 或非空 `files`；只写 `exitCode` 会被拒绝。`exitCode` 默认 0，`stdout` 与副作用文件按实际字节精确比较。
- 副作用文件固定相对每案例副作用目录读取；读取时拒绝符号链接、非普通文件和目录逃逸。
- `timeoutMs` 取值 50..10000；超时、崩溃、进程信号终止、输出超限、入口缺失、缺失案例文件、契约篡改、运行中快照变化都判失败或阻塞，不算通过。

## Node v26 安全执行边界（实测）

在 Node `v26.13.0`（Windows）上实测，目标子进程以以下参数启动：

```text
node --permission
     --allow-fs-read=<replicaDir>
     --allow-fs-read=<perCaseEffectDir>
     --allow-fs-write=<perCaseEffectDir>
     <entry> <args...>
```

并显式替代环境变量，不继承宿主 `NODE_OPTIONS`、`PATH`、HOME 等；`cwd`、`TMPDIR`/`TMP`/`TEMP` 和 `AUDIT_EFFECT_DIR` 指向每案例副作用目录。

权限探测 `probeSafeExecution` 会实际尝试并确认：

- 读取副本和写入副作用目录成功；
- 读取/写入/列出允许目录之外失败（`ERR_ACCESS_DENIED`）；
- `child_process` 启动失败；
- `worker_threads` 构造失败；
- `process.binding('fs')` 被拒绝；
- 对本地回环 `127.0.0.1:1` 发起真实 `net.connect` 连接尝试，必须以 `ERR_ACCESS_DENIED` 失败（不产生外部网络流量，捕获后销毁 socket）；若旧运行时未限制网络、连接成功或超时，探测失败并阻塞；
- 允许目录之外没有产生写入。

在 `--permission` 下，以下能力默认被拒绝：`child_process`、`worker_threads`、native addons、FFI、网络、inspector、WASI、OpenSSL store。探测同时实际验证回环网络连接返回 `ERR_ACCESS_DENIED`；若当前 Node 不支持这些参数、旧运行时未拒绝回环连接，或探测中任一限制未生效，`runValidation` 返回 `SAFE_EXECUTION_UNAVAILABLE` 且 `verdict: "BLOCKED"`，不启动目标代码、不写入通过证据。

**精确边界**：这是目标 Node 进程内的权限模型与路径白名单，不是操作系统沙箱、容器或用户 ACL。验收与证据保护来自“文件位于副本之外 + 目标进程只能读取副本/只能写每案例副作用目录 + 禁止子进程/worker/addon/FFI + 契约哈希与快照前后校验”，不是同用户只读文件标记。同一 OS 用户下运行的受信任进程（例如主会话或控制器）仍可读写任务目录；Node 运行时自身漏洞、OS 级同用户恶意进程或物理访问不在保证范围内。因此该模块只隔离被测目标进程对验收/证据的普通 Node 文件与进程操作，不宣称隔离任意本机代码。

## 攻击与故障行为记录

- 目标尝试改写/删除验收契约、删除验收目录、伪造证据文件：全部被 Node 权限模型拒绝为 `ERR_ACCESS_DENIED`；运行前后重新校验契约版本链哈希，验收文件字节不变且不产生伪造证据文件。
- 目标打印 `PASS` 并退出 0，但契约期望其他输出：因 `stdout_mismatch` 失败；即使输出与预期相同后超时，也因 `timeout` 失败；进程被信号/异常终止因 `crash` 或退出码不符失败。
- 目标试图“跳过”某案例：验证器总是遍历当前契约全部案例，逐案例写入结果；分母为契约案例总数，部分通过不会返回 `PASSED`。外部删除案例文件或删除契约中的案例会触发 `ACCEPTANCE_CONTRACT_CORRUPTED` / `NO_ACCEPTANCE_CONTRACT`，旧通过也不会被复用。
- 追加回放由模块强制执行：尝试追加一个在当前修前快照上已经通过的新案例会返回 `APPEND_REPLAY_DID_NOT_FAIL`，候选版本不发布，旧契约版本与证据不受影响。
- 开发者测试在副本内改绿只影响开发测试本身，不影响冻结契约、证据或 `checkValidationPass` 判定。
- 安全执行不可用（例如指定不存在的 Node 可执行文件）：探测失败并阻塞，不产生通过证据。

## 主会话/监督者接入说明（未在本准备分支执行）

本准备分支按限制不改既有 `tasks.mjs`、`store.mjs`、`git-baseline.mjs` 和 `scripts/audit-controller.mjs`。监督者接入时建议：

入口可直接从 `./audit-controller/validation.mjs` 导入本模块公开函数；客户端只应依据返回的 `ok`、`verdict`、`passed`、`denominator`、`contractVersion`、`contractHash`、`snapshotId` 与证据路径判断，任何 `ok: false` 或 `verdict: "BLOCKED"` 都必须按未通过处理。

1. 在 `scripts/audit-controller.mjs` 增加独立命令（名称可自定）：
   - 冻结：从 JSON 文件读取案例数组并调用 `freezeAcceptanceContract({ stateDir, taskId, cases })`；仅在实现开始前由主会话执行。
   - 追加：在任何新修复写入副本前调用 `appendAcceptanceCases({ stateDir, taskId, newCases })`。模块自动在当前修前快照上回放并校验新增案例失败，返回 `replay` 与 `replayEvidence`；宿主不需要也不能靠手动重写旧源码补做回放。
   - 验证：调用 `runValidation({ stateDir, taskId })`，把返回的 `verdict`、`denominator`、`contractVersion`、`snapshotId` 与证据路径写入宿主摘要。
   - 状态/历史：调用 `checkValidationPass`、`listValidationEvidence`、`compareValidationEvidence` 给宿主展示逐项前后对照；不要用目标 stdout 作为状态来源。
2. 接受门禁：先等待 #92 验收通过，再把 `checkValidationPass({ stateDir, taskId }).passed === true` 作为任务接受的必要条件之一；本模块不修改 `task.phase`，也不自动标记接受。代码在通过后发生任何变化时，重新运行 `runValidation` 前旧结论保持失效。
3. 现有基线/存储接口复用：任务读取使用 `store.readJsonStrict` 与 `tasks.isValidTaskSchema`；快照使用 `git-baseline.exportDeliverableDiff` 的 `currentSnapshotId`；契约与证据使用 `store.writeJsonAtomic`、互斥锁与任务目录之外的 `validation/` 子树。因此无需修改既有 `tasks`/`store`/`git-baseline` 内部结构。
4. 保护任务目录：目标只有副本读权限和每案例副作用目录写权限；宿主不要将验收契约、证据或其父目录复制进 `replica/`，也不要让目标进程以同用户不受限方式直接启动。
5. 清理：`tasks/<taskId>/validation/effects/` 仅保存副作用运行目录，证据 JSON 已记录实际内容哈希与截断文本；确认无需保留原始副作用目录后可由宿主清理，验收与证据历史不要删除。

## 可复现验证命令与结果

本准备分支实跑：

```sh
node --test test/audit-validation.test.js
```

观察到的结果（Node v26.13.0，Windows）：

- 10 个测试全部通过，0 失败。
- 通过测试名：
  - `Node permission probe enforces filesystem, network, child, worker, and binding restrictions`
  - `paired tiny program fails before repair, passes after repair, and reject-all regression is caught with stale pass invalidation`
  - `appending confirmed cases is versioned append-only, replays on pre-fix snapshot, and preserves history and denominator`
  - `target attacks, forged output, timeout, and crash cannot pass; side effects are verified; external contract tamper fails closed`
  - `validation fails closed when safe execution runtime is unavailable`
  - `concurrent appends publish complete replayed versions without losing contract parents`
  - `a crash during pre-fix replay never publishes a half-verified contract`
  - `target timeout kills a SIGTERM-trapping process while a timely neighbor still succeeds`
  - `oversized target effects are rejected without loading contents while exact-size effects pass`
  - `a newer failed execution supersedes a pass even when controller clock moves backward`

证据文件的时间前缀在同一验证锁内至少比已发布前缀加一，时钟回拨或同毫秒运行不会改变发布顺序，无需额外计数文件。真实目标在同一代码快照上先通过、后失败的时钟回拨测试在修复前错误返回通过，修复后正确选择最新失败。

副作用文件在目标退出后按冻结预期字节数限制读取：超过预期长度直接记为不匹配，不载入内容或计算整文件哈希。实际目标创建 2 MiB 文件的测试在修复前失败，修复后拒绝；相邻精确长度的正常文件通过。同用户并发恶意进程仍不在该边界内。

崩溃回归通过公开追加接口启动真实控制器和目标程序，在目标实际运行时终止该控制器，再检查发布版本；旧实现实际暴露 v2，修复后保持 v1。目标超时使用强制终止信号，避免 POSIX 程序忽略 SIGTERM 后无限等待；Windows 本地验证通过，POSIX 行为由 Linux CI 验证。

数据与限制：

- 测试使用临时 Git 仓库、临时状态目录和本地 Node 小程序，不调用真实外部模型/Worker CLI，不读写用户配置。
- 尚未运行真实 Pi 集成实验或 M4 外部盲测；这些属于后续任务，不在本准备步范围。
- 该模块未接入现有 CLI 入口，需监督者按上节完成接入和最终全量门禁；准备分支不作为 #93/#90 已完成或已接受的声明。
