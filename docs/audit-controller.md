# AGY 本地审计控制器

当前 AGY 会话负责工程判断。控制器只向已运行的 Bridge 派发受限 Pi，绝不启动 Gemini。下面的离线验证和真实模型探针是两项独立检查。

## 独立安装和示例

行为验收需要 Linux、支持权限限制的 Node 26 和 `/usr/bin/bwrap`；权限探针不通过就停止，不降级为无隔离运行。见[隔离和运行条件](https://github.com/luodaoyi/agent-bridge-rs/blob/main/docs/audit-validation.md)。安装到单独目录，不运行全局安装、Hook 安装或配置修改。下面的 POSIX shell 示例在仓库根目录执行，`work` 应位于被审仓库之外。

```sh
work=$(mktemp -d)
npm pack --offline --ignore-scripts --pack-destination "$work"
npm install --prefix "$work" --offline --ignore-scripts --omit=optional --no-audit --no-fund "$work"/*.tgz
audit="$work/node_modules/.bin/agent-bridge-audit"
export AGENT_BRIDGE_AUDIT_STATE_DIR="$work/state"
git init -q "$work/sample"
printf '%s\n' 'console.log("yes")' > "$work/sample/app.mjs"
cat > "$work/config.json" <<'JSON'
{
  "goal": "只接受 valid，保留正常输入",
  "acceptance": ["接受 valid", "拒绝 invalid"],
  "readPaths": ["app.mjs"], "writePaths": ["app.mjs"],
  "roles": {
    "implementer": {"model":"provider/implementation-model", "reasoning":"high"},
    "auditor": {"model":"provider/audit-model", "reasoning":"low"}
  },
  "limits": {"maxAuditRounds":3, "maxTotalRounds":5, "maxFixAttemptsPerRootCause":2},
  "cases": [
    {"id":"good", "requirementId":"AC-1", "description":"正常输入", "entry":"app.mjs", "args":["valid"], "expect":{"stdout":"yes\n"}},
    {"id":"bad", "requirementId":"AC-2", "description":"错误输入", "entry":"app.mjs", "args":["invalid"], "expect":{"stdout":"no\n"}}
  ]
}
JSON
"$audit" create --repo "$work/sample" --config "$work/config.json" > "$work/view.json"
id=$(node -p 'require(process.argv[1]).taskId' "$work/view.json")
"$audit" show --task-id "$id"
"$audit" report --task-id "$id"
```

示例创建时即冻结并运行两项验收，正常输入通过，错误输入失败。`report` 此时为 `INCOMPLETE`。安装只含控制器所需的 JS 和文档，省略可选平台依赖后需另备兼容的 Runtime 可执行文件。真实派发前须明确授权真实额度，创建前将两个占位选择器换成本机已配置的 Pi 模型。也可用 `--implementer-model` 和 `--auditor-model` 指定。没有默认模型，选择器必须写成显式的 `provider/model` 结构（支持多级模型路径，可带思考级别后缀），不按厂商名称硬编码判断。思考级别可写为选择器后缀或 `reasoning`，两者冲突会拒绝。记录实际传给 `--model` 的值，未指定的思考级别为 null，无法证明服务端内部路由。其他平台能打开 CLI，不代表能完成行为验收。

创建时按顺序选择并记录原生 CLI。优先采用 `create --config config.json --bridge-bin <原生程序路径>`，其次为配置顶层 `bridgeBin`、`AGENT_BRIDGE_BIN`、`AGENT_BRIDGE_BINARY`。显式路径相对于创建时的工作目录解析。未指定时优先查找 `AGENT_BRIDGE_HOME/bin/` 或默认 `~/.agent-bridge/bin/` 中的原生程序，最后才在 PATH 查找 `agent-bridge`（Windows 为 `agent-bridge.exe`）。建议使用绝对路径。`show --full` 的 `bridgeBin` 可核对选择结果。控制器不经 Shell 启动 `.cmd` 或 `.ps1`。版本不匹配时查看 `failure` 及 `reports[].failureDetail` 的 `cliVersion`、`serverVersion`。不会强制重启服务或关闭其他会话。

## 宿主动作

`create`、`show`、`continue` 默认只返回推进所需的状态、证据摘要和可用动作。加 `--full` 可看详细记录；`report` 默认完整。

每步先读 `allowedActions`。把最新返回的 `phase`、`snapshotId`、`revision` 原样写入动作，并指定 `type`。在有真实派发授权时可执行下面的例子。每次从最新结果生成下一个文件。重复提交旧动作会被拒绝。

```sh
node -e 'const {phase,snapshotId,revision}=require(process.argv[1]);console.log(JSON.stringify({phase,snapshotId,revision,type:"implement"}))' "$work/view.json" > "$work/action.json"
"$audit" continue --task-id "$id" --action "$work/action.json" > "$work/next.json"
```

| 动作 | 宿主填写的其他字段和效果 |
| --- | --- |
| `implement` | 只允许基线预验证后的一次初始实现。已有实现可直接 `audit`。写入后自动运行完整验证。 |
| `audit` | 新建只读会话。提供目标、验收要求、原始基线标识、相对于基线的前后补丁、当前文件和逐项验证摘要。常规名额用尽后必须已完成设计复查，后续审计提供 `reason` 描述验证目标。 |
| `decide` | 传 `finding`。处理 `pendingItems` 时另传对应 `reportId`、`itemId`，在 evidence 数组中引用该报告。所有报告项均需裁决。 |
| `merge` | 传 `sourceRootId`、`targetRootId` 和 `reason`。合并保留别名和去重后的修复历史。 |
| `append` | 已确认的 `rootId` 和 `cases`，格式同创建。新用例须属于该根因需求并在修前重放失败；根因合并后仍保留这些用例作为解决条件。 |
| `repair` | 传 `rootIds` 数组。只派发已确认根因的必要复现。计算逐项失败转通过和合法回归，未证实的收益按无收益处理。验证成功后仍需宿主裁决 `resolved` 并完成当前快照审计。 |
| `review` | 传 `reason`。干净只读设计复查最多一次，占用一个名额。两次局部尝试后须提供 `alternateEvidence`，含 `oldAssumption`、`replacement`、`deletedLogic`、`validation`。替代设计只允许一次。 |
| `exempt` | 宿主提交 `behaviorUnchanged: true`、完整差异的非空 `reason`，以及覆盖全部变化路径的 `changes: [{path, kind, reason}]`。`kind` 只接受 `style`、`comment`、`formatting`、`spelling`、`documentation`；行为、交互或可执行配置变化必须审计。不同扩展名可以一起豁免，程序不解析代码语义，不按扩展名代替判断。豁免绑定完整当前快照，独立验证必须通过；二进制或可执行模式变化不能豁免。 |
| `validate` / `recover` | 分别复跑中断验证、恢复已记录的意图。以 `show` 返回为准。 |
| `finish` | 传 `reason` 说明宿主对完整验收的判断。重新验证并生成终态。只有真实需求、授权或兼容性冲突才提交 `conflict`。 |

新派发时可在动作中传 `"selection":{"model":"provider/model","reasoning":"low"}` 覆盖本次角色默认值，不能改用非 Pi Worker。冲突或不支持的选择在预留和启动前拒绝。`recover` 只沿用原请求和原选择，不接受新模型。报告的 `launch` 区分请求值、交给 Bridge CLI 的选择器及回执状态、模型和推理档位的 Worker 确认状态。权限回执只证明角色与权限就绪；Runtime 的模型字段和请求回显不证明服务端实际生效，未核实就显示未知。

`execution`、`reportStatus` 和独立验证摘要分开。执行结束不等于代码验收通过；真实回归仍进入裁决。关闭结果不明时恢复原请求，不另派写入者。当前 Runtime 没有统一、可校验的 Pi 供应商额度错误码；不得把不明错误当成额度不足或自动切换。AGY 只能在有可信额度证据时征询是否重试或明确切换。

例如提交 `decide` 时，`finding` 可为下列对象。

```json
{
  "title":"错误输入被接受", "caseId":"bad", "requirementId":"AC-2",
  "expected":"拒绝 invalid", "trigger":"传入 invalid", "actual":"输出 yes",
  "impact":"错误数据进入后续流程", "evidence":["bad"], "status":"confirmed",
  "reason":"独立验证复现", "newRootReason":"首次发现输入校验缺失"
}
```

证据可以引用当前用例、当前验证 ID、同快照有效审计请求 ID，或写成 `{"external":"可复核来源和定位","snapshotId":"当前快照 ID"}`。外部内容由宿主核实。`status` 支持 `pending`、`confirmed`、`duplicate`、`resolved`、`rejected`、`out_of_scope`。重大风险用 `significant: true`。再次裁决、重新打开时填 `rootId`，重复项填 `duplicateOf`。同用例另建根因须 `historyChecked: true` 并说明独立依据。

终态按真实冲突 `NEEDS_DECISION`、确认缺陷 `UNRESOLVED`、证据不足 `INCOMPLETE`、全部通过 `PASSED` 的顺序判断。`conflict.kind` 限 `requirements`、`authorization`、`compatibility`。中文填写 `cause`、`impact`、`attempts`、`complexity`、`options`（至少两个不同选择及各自影响）、`recommendation` 和 `reason`。普通工程判断或预算耗尽不提交冲突。`ok` 表示命令执行成功，交付前必须检查 `report.status`。

## 恢复、排查和清理

- 同目标和范围重复创建会复用原任务和冻结配置。以 `taskId` 继续。同一仓库存在范围可能重叠的活动任务但目标措辞或范围不同时，`create` 返回 `AMBIGUOUS_ACTIVE_TASK`，不会静默新建并重置预算；通配符只按固定前缀排除明确不相交的范围。宿主确认属于独立任务时在配置或选项提供 `identityDecision: { reason }`，记录原因后再创建。`create` 不传配置仍为旧版基线操作。旧 `resume` 和 `export-diff` 不推进审计。默认交付 `evidenceRefs.patchFile`，不自动应用、提交或清理源文件。
- `tasks/<taskId>/host.json` 保留阶段、验证历史、裁决和独立意图。`bridge-state.json` 保存逻辑请求、策略、模型、会话和完整报告。`budget.json`、`findings.json`、`validation/` 保存计数、根因和契约证据。跨记录合并中断后下次读取先补齐两本账，再返回新版本。验证中断时保留原修改。 已观察到的产物缺失、非普通文件或行为断言失败可作为失败证据；不能确认被测程序运行的超时、崩溃或隔离错误仍按证据不足处理。不要删除状态重试或恢复旧预算。报告缺失、策略握手失败、版本不符、验证权限不足或命令行长度超限都不能通过。如果 `allowedActions` 包含 `recover`，续跑同一请求，不重新创建任务。用尽通信恢复次数后检查 `failure` 和 Bridge 记录。
- `show` 和 `report` 重新核对当前差异。通过后副本变化、证据丢失或授权源文件并发变化会阻止再次报告通过。Pi 工具限制依赖可信 Pi 和扩展，不是任意代码的 OS 沙箱。独立验证通过 Linux Bubblewrap 隔离，被测程序不能看到宿主验收契约和证据。被测程序限 Node 入口，验收材料和私有状态须位于源仓库和副本之外。不要把原始会话、私有路径、验收答案或凭据写入公开报告。
- 仅在不再续跑、确认自有会话已关闭、归档补丁与必要证据后，清理该任务目录。不要清理其他任务、共享锁或全局配置。
- 离线测试执行 `node --test test/audit-host.test.js test/audit-controller.test.js test/audit-package.test.js`。发布流程通过 `scripts/stage-npm-alias.mjs` 同步新入口、控制器模块与文档；包测试实际打包、离线安装根包与别名包，再从安装目录执行双向验证与未审计报告检查。
- CI 在隔离 Linux runner 用已安装 npm CLI、真实 Pi 和确定性本地模型服务验证实际工具调用、正反向验收与宿主裁决，不消耗外部模型额度。
- 外部真实模型端到端冒烟使用 `node scripts/audit-host-smoke.mjs --run-live <absolute-native-binary> <role-models.json> <new-evidence-directory>`，配置含 `implementer` 与 `auditor` 模型字符串。探针使用独立测试 Runtime，从修前失败经过实际实现、独立验证和只读审计到最终验收，核对源文件与自有会话清理。意外审计发现会使探针失败并保留证据，不会自动拒绝意见。默认测试不运行真实模型。
