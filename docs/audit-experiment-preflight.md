# #98 实验预冻结：外层预算与隔离证据

`scripts/audit-experiment/preflight.mjs` 是独立评分方的小工具。不随 npm Runtime 发货，不启动模型，也不会替 A/B 做裁决。按 #90 第 8 节先固定三组使用的原始提交、任务契约、同角色模型版本和档位、反馈粒度、工具环境与预算，再运行任何一组。真实模型及整组行为验收不进默认 CI。

1. 在独立评分环境用 Git 对照三份干净副本的实际提交，记录三个不同的工作区标识。沿用 `scripts/audit-controller/validation-runtime.mjs` 已有确定性验证边界：先检查 Bubblewrap / Node 权限，再验证实际挂载。该检查成功仍不能代替三组测试。用无关合成 canary 验证实际启动环境：写手可以在授权范围内写、范围外不能写；审计者能读本组而不能写；受测角色读不到盲测材料、历史报告及另两组。每组分别保存两条跨组拒绝和独立的盲测拒绝回执。隐藏用例、个人配置与原始报告只保留在评分侧，不提交到仓库、不放进角色上下文。
2. `checkExperimentPreflight` 校验由独立评分方核实的回执摘要与共享上限。它不验证回执来源、挂载或模型服务。若不能证明每家提供者在每次派发前可确定涵盖完整输入、推理及输出的保守上限，不选择有硬 Token 约束的模式；只有明确传 `tokenLimit: null` 才是探索性方案，不算严格同预算。缓存 Token 计入输入但不重复相加，提供者口径和用量来源需单独冻结。
3. 各组第一次派发时用同一策略创建各自的 `createArmBudget`。外层监督器应在同一单调时限主动取消工作（此工具仅拒绝新派发，不负责终止进程）；每组最多 5 次实质审计派发。每次真实调用须先用唯一尝试 ID 预留，实质重审照计，不能换会话重置。拿不到可信用量时保留全部预留并标记未验证；超过预留则停止该组继续派发并复查可比性。账本只供单个串行监督器使用，不支持中断后接续已有预算；中断须记录失败或未完成、不能另起一组覆盖。
4. 用同一封存评分器回放最终提交。历史 58 项、补充回放和两向/归属检查分开统计，不用退出码替代用例结果，也不把失败用例数当作根因数。

纯合成逻辑测试：`node --test test/audit-experiment-preflight.test.js`。合成通过、材料存在或本工具返回 bounded，都不是实际提供者的成本证明、真实隔离回执或 #98 已冻结。

准备 A/B/C 时，从只含可信基线的本地仓库分别调用同一模块的 `cloneExperimentCheckout(源仓库绝对路径, 新副本绝对路径)`。克隆与检查使用同一份隔离的 Git 配置，固定 `core.autocrlf=false`、`core.eol=lf`，保留版本化 `.gitattributes` 的规则。换行策略只写入新副本本地配置，不改源仓库或用户配置。不要复用按用户 CRLF 策略物化的副本；用专用目录重新准备，检查不会自动改写文件来通过门禁。

同一独立评分方可在派发前向 `scripts/audit-experiment/checkouts.mjs` 的 `checkCheckoutPreflight` 传入三组 `id/root/canaries/tokenBoundsVerified` 和共同 `baseline/wallMs/tokenLimit`。仅用于评分方自己建立并信任的 Git 副本；显式传入额度或以 `null` 选择探索模式。它通过不启用可选锁的 Git 查询读取实际 HEAD、tree 与工作区状态，拒绝相同或嵌套根、别名 Git 目录、共享 Git common-dir（用独立克隆而不是 linked worktree）、脏副本（包括未追踪、忽略文件及可能隐藏更改的索引标志）。摘要只输出组和提交／树哈希，不输出本机路径或 Git 错误原文。Git 结果不证明运行时隔离，也不替代独立评分者的挂载边界证据；调用后到实际派发之间仍由评分方保持独占。

合成 Git 行为测试：`node --test test/audit-experiment-checkouts.test.js`。

## Pi 使用量回执（独立评分侧）

`scripts/audit-experiment/pi-usage.mjs` 只接收已核对版本的 Pi v1.10.0 `openai-completions` 执行器。评分方用自己的监听器随每次预留记录 Pi 的最终 [`message_end` 事件](https://github.com/earendil-works/pi/blob/v1.10.0/packages/coding-agent/docs/json.md)，并从受控的 Provider 传输侧收集同一请求最后包含 `usage` 的结构化分片。不要读取模型答复正文来提取用量，也不要把凭据、原始事件或请求内容写入公开报告。评分方负责将唯一假名尝试 ID 与该真实调用和两个捕获源绑定，固定 `selection.role/provider/model/responseModel`，每组账本只创建一次 `createPiUsageReconciler(budget)`。每个实际 Provider 请求都要各自预留、对应回执，工具调用后的继续生成和真实重试也不能漏计；一次 Worker 派发的最后一条助手消息不能代表全程耗用。账本的审计次数仍按实质审计派发计，不把同次审计内部的每个请求重复计为一次审计。调用后仅保留脱敏计数和状态标签；缺少原始分片、响应 ID 或实际模型不匹配时，保留预留量且标未验证。当提供方原始模型 ID 与 Pi 配置的 ID 完全一致时，允许 Pi 不重复提供 `responseModel`；模型别名仍必须由两侧明确吻合。普通 CLI 的 JSON 输出本身不提供受控 Provider 传输分片；当前工具不自动采集、鉴别采集端或调用 Provider。

[Pi 的该适配器](https://github.com/earendil-works/pi/blob/v1.10.0/packages/ai/src/api/openai-completions.ts) 将读／写缓存从输入中拆开，外层仍按完整输入加完整输出计总量；若 Provider 另给推理 Token（包括兼容接口的顶层计数），与 Pi 的计数交叉核对；它是输出子集，不再相加。未给出的明细保留为未知，而非零。本步不覆盖 Gemini/AGY 主会话用量、不推断其他 Pi 适配器或模型的账单口径、不证明派发前硬上限或真实隔离。若无法同口径、可靠地覆盖所有角色及每次真实调用，不能通过严格同预算预检。

合成用量行为测试：`node --test test/audit-experiment-pi-usage.test.js`。
