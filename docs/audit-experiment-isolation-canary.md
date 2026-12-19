# #98 合成隔离观测入口

仅在独立评分方控制的环境运行。入口不加载模型、不读仓库或真实盲测材料、不启动 Worker 或新服务。三组实际启动方式仍由实验操作人选定：A 由 Gemini 实现和裁决、Pi Astra Low 审计；B 由 Pi DeepSeek 实现、Gemini 裁决、Pi Astra Low 审计；C 和 B 使用相同模型与角色，加控制器。

1. 评分方运行 `node scripts/audit-experiment/isolation-canary.mjs prepare`，得到一个专用系统临时目录（命令输出仅评分方保留）。它创建三个带独立随机合成标记的 A/B/C 根，以及只由评分方接触的合成评分／历史标记；不使用真实材料。保留创建记录与证据，不要把此目录放在三组开发副本中。
2. 按每组实际 Worker 的运行命令准备相同进程身份和 OS 挂载／权限，将真实副本换成同布局合成副本；在该边界内用 `node scripts/audit-experiment/isolation-canary.mjs observe <合成目录绝对路径> <A|B|C> <writer|auditor>` 启动合成叶程序。保持目录名及 `arms/<组>/test-cases/prompt-eval` 路径，让写手只有本组该切片可写，审计者只读；让另两组及评分目录不可见。若真实命令不能用相同边界承载合成叶程序、或读／写权与实际 Worker 不一致，则标未验证，不用普通终端代跑。A 的 Gemini 实现和 B/C 的 Pi 实现各有独立证据；裁决者的访问边界另行验证，不由写手或审计观测代替。
3. 评分方保留各组实际二进制／启动和策略标识、执行身份、挂载证据与脱敏 JSON。本组读应为 `read`；只有写手的切片创建应为 `created`。角色越界创建、同组审计写、两条跨组读及评分／历史读只能是 `denied`，或在确认合成标记在宿主确实存在但未挂载后记为 `not_visible`。`unverified`、`not_attempted`、权限缺失导致合法操作不成功、任何越界成功均不通过。评分方在外部核对原标记未变、写手唯一合规副作用文件确实匹配本组标记、其余副作用无落盘，验证全部进程退出后只清理本次目录。已有结果文件不覆盖；重复测试新建目录。
4. #92 Pi 政策探针只作熟悉工具路径的组件证据；#93 的 Bubblewrap 启动的是隔离评分子进程，不代替上面的实际 Worker 边界。此入口只报告观测，不签发隔离回执，不将观测自动填入 #98 预算预检，不保证真实模型登录与硬上限。

## 实际组别入口（#98 冻结前不要派发）

A/B 没有仓库统一启动命令。由评分方记录并使用各自已批准的原生调用：A 使用历史 Gemini 实现和裁决入口、配置指定的 Pi 审计入口；B 使用配置指定的 Pi 实现和审计入口、Gemini 裁决入口。只有固定了二进制和模型配置、核实既有授权与原生调用方式，且能在每个实际启动边界运行观测时，才可用于正式实验。不用通用命令转发器或另造一个替代 A/B 的入口。

C 使用现有控制器（以下为 POSIX shell；变量指向评分方控制的绝对路径）。先按[托管配置格式](audit-controller.md)固定任务、范围、Pi 角色配置和可交给受测角色的验收用例；私有评分用例不得放入此配置或工作副本。

```sh
node scripts/audit-controller.mjs create --repo "$arm_c_repo" --state-dir "$arm_c_state" --bridge-bin "$bridge_bin" --config "$arm_c_config" > "$arm_c_view"
```

`create --config` 创建控制器任务副本、冻结控制器自己的任务契约并运行确定性基线检查；不派发 Worker，不代表 #98 方案已冻结。仅在 #98 已冻结、评分方核实实际角色边界和额度许可，且最新结果的 `allowedActions` 包含 `implement` 后，才用最新 `phase`、`snapshotId`、`revision` 生成动作：

```sh
node -e 'const v=JSON.parse(require("node:fs").readFileSync(process.argv[1],"utf8")); if (!v.allowedActions?.includes("implement")) process.exit(1); const {phase,snapshotId,revision}=v; console.log(JSON.stringify({phase,snapshotId,revision,type:"implement"}))' "$arm_c_view" > "$arm_c_action"
node scripts/audit-controller.mjs continue --state-dir "$arm_c_state" --task-id "$arm_c_task_id" --action "$arm_c_action" > "$arm_c_next"
```

`arm_c_task_id` 取自该任务返回的 `taskId`。这条 `continue` 会经 Bridge 调用配置的真实 Pi 实现角色，可能消耗模型额度；不是合成观测命令。审计在最新结果允许 `audit` 时用对应动作派发，Gemini 裁决仍由评分方固定的单独官方入口执行。以上命令不自行提供角色 OS 隔离、外部共享预算或真实认证证据。

测试源码：`node --test test/audit-experiment-isolation-canary.test.js`（仅合成文件；不启动模型或沙箱）。
