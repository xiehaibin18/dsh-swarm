# dsh-swarm 设计稿

> **定位**：基于 DSH/Cordis 插件契约的轻量级**集群智能体桥接系统**——由一个挂在 Host 内的外部插件 + 一个极薄的 Bun REPL MCP 客户端组成。  
> **实施策略（BSH 优先）**：命名沿用 `dsh-*` 插件体系（因底层复用 `@deepseek-ai/dsh-*` 核心契约，天然保留较高的 DSH 兼容潜力），但**开发与验证以 BeepSeek Harness（BSH / Bun / `dsh-web-aot`）为唯一短期优先级，不以兼容原版 Node.js DSH 为短期目标**。  
> **核心理念**：不照搬标准 ACP，直接面向“多模型、高并发、错峰控资源”的集群编排场景设计极简协议。

---

## 1. 为什么这样设计（以及与 DSH Team / Workflow 的关系）

1. **零重复配置，直接复用 BSH 能力**
   - 复用 BSH 已配置的 `llm-pi-ai`（兼容 OpenAI Responses / Chat Completions / DeepSeek / 自定义网关与凭据存储）、`dsh-agent-loop`、`dsh-llm-retry`、OS 沙箱与现成工具集。
   - 复用常驻的 `dsh-web-aot` 进程，几乎零冷启动，无需再维护第二份独立 AOT 宿主。
2. **零侵入上游仓库（严格遵守 AOT 外部插件边界）**
   - 服务端作为一个**外部 Cordis 插件**通过 BSH 的磁盘插件机制加载（`--aot-allow-code-from-disk`），不修改 `beepseek-harness` 上游核心代码。
   - 仅从 `AOT_THIN_WORKSPACE_EXTERNALS` 白名单导入运行时值，其余服务一律通过 `ctx` + `import type` 消费，确保与 `dsh-web-aot` 共享单例。
3. **与 DSH 内置 Team / Workflow 的定位区分与复用策略**
   - **不套壳 `dsh-agent-team`**：Team 面向长周期、强持久化、共享任务板与成员互聊，偏重且 token 开销大，不适合作为外部轻量并发蜂群。
   - **不套壳 `dsh-tool-workflow`**：Workflow 面向 DSH 内部主模型在 PTC 沙箱内写脚本扇出，若外部宿主再经 ACP 调用它会出现“总指挥套总指挥”，且它仅按并发 Agent 数（`maxConcurrentAgents`）一刀切限流，缺少按工具重量的错峰排队。
   - **直接复用 DSH 已验证的 5 项底层做法**：
     1. `workflow-ptc` 的 `PtcWorkflowRun` 生命周期模式：集中持有 `AbortController`、同时跟踪“启动中”与“已发布”句柄、取消与 `dispose()` 等待全部子任务完全停稳；
     2. `dsh-subagent` 的权限/沙箱固定模式：在子 Session 日志写入 `approval/policy = 'never'` 与 `sandbox/mode`，直接复用 BSH 原生无弹窗拒绝与 OS 沙箱边界；
     3. `dsh-subagent` 的作用域 `structured_output` 工具模式：按 run 注入 JSON Schema 校验 + `exec.concludeTurn()` + `tools/result` 两阶段提交，大幅提升开源模型集群结构化聚合可靠性；
     4. `dsh-subagent` 的 `AssistantOutputFold` 最终答案提取规则（优先取最后一条非空 `assistant/message`，回退到累积流式文本）；
     5. `dsh-agent` 的 `ctx.agents.createFromData()` 纯内存无落盘通道 + `tools/execute` 分级车道中间件。
4. **高并发思考 + 本地工具错峰排队**
   - 多个 Agent 90% 的时间在等远端 LLM 网络流式返回，可放开高并发；
   - 真正消耗 CPU/内存的本地工具调用（如 `grep`/`rg`、`bash`）通过 BSH 原生 `tools/execute` 中间件收口到**分级限流车道**里错位执行，避免 Mac 内存/IO 被打爆。
5. **原生面向集群，不背 ACP 包袱**
   - 去掉标准 ACP 面向 IDE 的冗余握手、权限弹窗交互和单会话偏重语义；
   - 原生支持**批量派发（batch）**、**结构化输出（`schema`）**、**按需工具白名单**、**纯内存回收**、**游标事件 + `waitAny / waitAll`**。

---

## 2. 总体架构

```mermaid
flowchart LR
    AGY["Antigravity / 宿主 Agent"] -->|MCP stdio: js + wait_for_event| MCP["dsh-swarm-mcp (极薄 Bun REPL 壳)"]
    MCP -->|HTTP + JSON over Unix Socket 0600| PLUGIN["dsh-swarm-plugin (外部 BSH/DSH 插件)"]

    subgraph BSH["BSH Host 进程 (常驻桌面 AOT 或独立无头实例)"]
        PLUGIN --> POOL["Swarm Run Manager (ctx.agents.create 并发池)"]
        PLUGIN --> LANES["Resource Lane Queue (tools/execute 分级限流)"]
        POOL --> LOOP["dsh-agent-loop + 独立 Scope / 工具白名单"]
        LOOP --> LANES
        LOOP --> LLM["dsh-llm / dsh-llm-pi-ai (Responses / DeepSeek / 网关)"]
        LANES --> TOOLS["按需裁剪工具集 (read / grep / edit / bash)"]
    end
```

### 双运行模式（解决故障隔离问题）
- **默认模式（共享常驻 Host）**：MCP 连向桌面端常驻 BSH Host 暴露的 `~/.dsh/swarm.sock`（可配），零冷启、共享配置与模型目录；任务默认落盘但以 `origin: 'side'` 隐藏于桌面侧边栏，可随时在 Swarm Observatory 一键跳转原生 BSH 会话复盘（显式 `visible: true` 才会出现在 BSH 抽屉列表里）。
- **隔离模式（独立无头 Host）**：当你正在开发/重启 BSH 本体，或要跑高风险大批量任务时，通过环境变量 `DSH_SWARM_SOCKET` 指向另一个独立无头 `dsh` 进程挂载的同款插件。**协议与 MCP 代码零改动。**

---

## 3. 核心机制一：分级资源车道（错位执行）

利用 BSH 工具流水线的 `tools/execute` waterfall 中间件，在插件内为所有集群 Agent 的工具调用套上一层全局信号量队列（Semaphore Lanes）：

| 车道（Lane） | 典型工具（已核实 BSH 实际工具名） | 默认并发上限 | 设计目的 |
|---|---|---:|---|
| `llm` | 集群 run 启动/追问轮次准入（租约占用至该轮次结束，同时限制并发活跃轮次） | `16` | 纯网络异步 I/O，放开并发让蜂群同时思考，主要防上游限流 |
| `io-light` | `read`、`read_image`、`web_fetch` | `8` | 轻量读文件与拉取，快速放行 |
| `search` | `grep`（ripgrep）、`glob`、`web_search` | `2` | 防止几十个 Agent 同时起 `rg` 把内存和磁盘打满 |
| `exec-heavy` | `bash`（`dsh-tool-bash` 沙箱非持久命令）、`write`、`edit`、`apply_patch`、`str_replace_editor` | `1` | 重型命令与写入自动排队串行，防 Mac 卡死与同目录写冲突 |

### 关键细节
1. **仅拦截集群 Agent，不影响人类桌面对话**：车道中间件挂在每个集群 Agent 自己的 `agentCtx.on('tools/execute', ...)` 上（利用 BSH 原生按 Agent 作用域过滤），桌面端人类正常会话完全不受集群排队影响。
2. **排队即支持取消**：等待信号量时绑定 `exec.signal`。任务在排队期间被取消，立刻移出队列并抛出 `AbortError`，BSH 会将其准确记为 `ABORTED_BEFORE_DISPATCH`，不会空跑重工具。
3. **超时解耦与透明排队**：工具执行超时从**拿到车道、真正开始执行**时起算；排队超时 `queueTimeoutMs` 默认为 `0`（不因排队强杀，按需可配），同时通过 `RunSnapshot.waitingLane` / `waitingMs` 实时暴露排队状态，取消时立即移出队列。
4. **复用内置输出裁剪与防爆兜底**：BSH `dsh-base` 已默认挂载 `dsh-spill-policy` 与 `dsh-compaction-tool-result-pruner`（`thresholdChars: 8192`），可自动压缩超长工具输出；对纯内存临时集群任务，无需重复造轮子，但可在 `tools/post-execute` 补充单次硬字节上限防异常大对象。

---

## 4. 核心机制二：蜂群 Agent 隔离、结构化输出与护栏

集群任务绝不裸用桌面端默认重型上下文，每次在 `setup(agentCtx, agent)` 阶段显式裁剪，并直接复用 BSH 原生机制：

1. **工具预设档位（Tool Profile）与执行运行环境（`runtime`）** — 全部使用 BSH `dsh-base` 已核实的实际工具名，并与外部 PTC 运行时插件解耦
   - **按需挂载轻量预设**：插件在 `cordis.patch.yml` 中自带两个极简预设：`swarm-native`（`@deepseek-ai/dsh-tool-registry-native` 配合显式 `allow` 白名单，**零 PTC 子进程**）与 `swarm-ptc-bun`（`dsh-swarm-plugin/ptc-registry` 受限 PTC 注册表，复用宿主原生 Bun `ptcRuntime`），仅含 `tool-fs` + `tool-fs-search` + `tool-bash`/`tool-pwsh` + `tool-web`。外部 PTC 插件（如 `dsh-ptc-runtimes`）通过逻辑标识与候选预设 ID 解耦对接（`psychoscript → ['swarm-ptc-psychoscript', 'ptc-psychoscript']`、`jillclimb → ['swarm-ptc-jillclimb', 'ptc-jillclimb']`，并支持通过 `runtimePresets` 配置覆盖）。
   - **默认行为不变 + 不可用即拒绝**：未传 `runtime` 时按现有规则推导（无工具为 `none`，有工具为 `direct`）；显式选择不可用或 `broken` 的 PTC 后端时启动前直接返回 `503 runtime_unavailable`，绝不自动降级或重放。
   - **PTC 与本级工具隔离关键点**：(a) 白名单过滤优先用 `tools.getRegistration()`（因 PTC Root 下 `tools.getAll()` 仅返回 `[run_code]`），并禁止在 `allowTools` 中填写 `"run_code"`；(b) `none` 与 `direct` 通过每 Agent 的过滤型原生 Root（`agentCtx.tools.setRoot`）按工具名与捕获到的定义身份严格放行，配合 `swarm-ptc-bun` 的 `dsh-swarm-plugin/ptc-registry` 与全路径单调 `tools.guard`，彻底杜绝 `cua_run_code` 或 Agent 本级同名伪造工具绕过 `tools.restrict`；(c) PTC 模式不使用 `complete: true`，而通过 `system-prompt/assemble` 仅保留 `swarm:instructions`、`tools:ptc-only` 与 `tools:sdk`；(d) `run_code` 豁免资源车道避免与内部 `bash`/`edit` 在 `exec-heavy` 死锁，内部 `tools.*` 仍按原车道限流；(e) `structured_output` 自动切换为 `await tools.structured_output(...)` 提示；(f) 在挂载预设后通过 `agentPresets.serviceFor(agent, "ptcRuntime")` 获取并持有精确隔离实例（`psychoscript` / `jillclimb` 绝不回退宿主原生 `ptcRuntime`），在取消、超时、TTL 到期、`dispose` 与 `shutdown` 时先于 `handle.dispose()` 释放。
   - `none`（默认推荐用于纯评审/分析/抽取/投票）：不挂载工具预设，`agentCtx.tools.restrict({ allow: [] })` 零工具，并调用 `agentCtx.systemPrompt.suppressRuntimeContext()` + 注入极简 `complete: true` 系统提示词（实测输入 token 从 ~2326 降至 ~355，省 85%）。
   - `readonly`：白名单 `['read', 'read_image', 'grep', 'glob']`，适合并发代码调研和审计。
   - `workspace`：白名单 `['read', 'read_image', 'grep', 'glob', 'edit', 'write', 'apply_patch', 'str_replace_editor', 'bash']`（必须传 `cwd`）。注：经核实 `dsh-base` 挂载的是非持久沙箱 `dsh-tool-bash`（不是常驻 PTY），不会泄露大量常驻 shell 进程。
   - 支持 `allowTools: string[]` 精细覆盖；未列出的编排/交互类工具（`subagent`、`workflow`、`todo_write`、`ask_user_question`、`exit_plan_mode`、`team_*`、`skill` 等）默认全部屏蔽。
2. **复用原生的无弹窗审批与 OS 沙箱策略**（复刻 `dsh-subagent/src/child-agent.ts`）
   - 在 `setup` 中直接向子 Session 日志追加：
     - `approval/policy`: `{ policy: 'never', source: 'delegation' }` — 在 `dsh-user-approval` 服务层确定性拒绝任何需人工审批的升权操作，**彻底杜绝弹出桌面审批框**；
     - `sandbox/mode`: `{ mode: profile === 'workspace' ? 'workspace-write' : 'read-only', source: 'delegation' }` — 直接复用 `dsh-sandbox-policy` 与 `dsh-fs-sandbox` / `dsh-bash-sandbox` 的物理路径边界，无需在 `pre-execute` 自己重造路径校验。
3. **复用作用域 `structured_output` 工具**（复刻 `dsh-subagent/src/structured.ts`）
   - 当请求携带 `schema`（JSON Schema 对象）时，在 `agentCtx` 上注册作用域专属工具 `structured_output`（绕过 `allow` 掩码，因自身作用域注册对 `restrict` 可见），配合 `@deepseek-ai/dsh-tools` 导出的 `validateJsonSchemaValue` + `exec.concludeTurn()` + 单调 `agentCtx.tools.guard()` 与 `tools/result` 两阶段提交，保证集群输出严格符合 Schema 且不产生后续多余轮次。
4. **零副作用消息来源与防失控护栏**
   - 投递输入时强制使用 `source: { kind: 'dsh-swarm' }`（而非 `'user'`）：经核实 `dsh-session-title` 仅对 `source.kind === 'user'` 触发自动标题生成，可**彻底避免 20 个集群任务意外触发 20 次后台标题 LLM 请求**。
   - `system` 自定义提示词默认通过 `agentCtx.systemPrompt.section({ name: 'swarm:instructions', complete: true, ... })` 独占注入（省略时使用极简默认提示词，且存在 `schema` 时自动合并 `structured_output` 指令，避免被 `complete: true` 遮蔽或混入桌面端长 persona）。
   - `maxSteps`、`timeoutMs` 与车道排队时长默认均不设程序硬上限（仅在调用方显式传入时启用自动拦截/取消），避免误杀正在推进的任务；同时每个 `RunSnapshot` 实时暴露 `steps`、`elapsedMs`、`idleMs`、`toolCalls`、`toolErrors`、`lastTool`、`waitingLane`、`waitingMs`、`lastActivityAt` 与 `usage`，让调用方在每次唤醒时清晰掌握个体进度并自主决定继续、`steer` 或 `cancel`。
5. **双通道生命周期（默认落盘可复盘 vs 按需纯内存零落盘）**
   - **默认 `ephemeral: false`（落盘持久化，随时可复盘）**：走 `ctx.agents.create({ sessionId, meta: { cwd, origin: visible ? undefined : 'side' }, ... })`——默认 `origin: 'side'`，会话完整落盘但被桌面侧边栏的列表/搜索过滤（不污染人类会话列表）；任何时刻都能在 Swarm Observatory 看板里一键跳转到原生 BSH 会话复盘完整轨迹。仅当显式传 `visible: true` 时才省去 `origin`，直接在 BSH 桌面 UI 侧边栏里实时围观。
   - **按需 `ephemeral: true`（纯内存零落盘）**：通过 `ctx.agents.createFromData(memoryData, { agentOptions, signal, setup })` 绕过 `session-persistence-jsonl`——零磁盘 I/O、零 `flock` 原生文件锁、同样以 `origin: 'side'` 标记 header 不进入桌面侧边栏；终态后保留精简结果供读取，超过空闲 TTL（例如 10 分钟）或调用 `POST /v1/dispose` 后立即 `handle.dispose()` 彻底回收，释放后看板提示该会话无法再跳转。
   - **历史清理**：已释放（disposed）的 run 会短暂保留在看板历史里，可调用 `POST /api/dsh-swarm/admin/clear-history`（或看板「清空已释放历史」按钮）一并移除已释放 run 与随之变空的 batch；已落盘的会话文件不会被删除。

---

## 5. 面向集群的定制轻量协议

### 传输层
- **通道**：Unix Domain Socket（默认 `~/.dsh/swarm.sock`，文件权限 `0600`），仅本机当前用户可访问，彻底绕开 BSH LAN 端口暴露风险。
- **格式**：Bun 原生 `Bun.serve({ unix })` 提供的极简本地 HTTP + JSON 接口（全部以 `/v1/*` 为前缀；事件流使用游标长轮询 `POST /v1/wait`，最稳定且天然适配 MCP 的 `wait_for_event`）。

### 最小端点清单（UDS `/v1/*`）

| 方法与路径 | 作用 | 说明 |
|---|---|---|
| `GET /v1/health` | 存活与负载探测 | 返回进程 PID、内存 RSS、活跃 run 数、各车道当前排队/占用数与 `runtimes` 可用性 |
| `GET /v1/models` | 列出可用路由 | 直接读取宿主当前可用的 provider / model 目录（含 Responses 路由） |
| `POST /v1/runs` | 启动单个 run | 传 `provider?`, `model?`, `prompt`, `system?`, `profile?`, `runtime?`, `allowTools?`, `schema?`, `cwd?`, `maxSteps?`, `timeoutMs?`, `ephemeral?`, `visible?` 等；`ephemeral` 默认 `false`（落盘、`origin: 'side'` 可复盘），`visible: true` 才进桌面侧边栏 |
| `GET /v1/runs/:id` | 查询单个 run | 返回 `RunSnapshot`（状态、文本、`structured`、`usage`、错误与 `disposed`） |
| `POST /v1/runs/:id/send` | 追加多轮消息 | 对尚未 dispose 的 run 追加 `followup` / `steer` |
| `POST /v1/batches` | 批量启动一组 run | 一次提交多个任务，支持 `concurrency` 控制同时起跑数量，返回 `batchId` 和各 `runId` |
| `GET /v1/batches/:id` | 查询整批 | 返回 `BatchSnapshot` 及各 run 快照 |
| `POST /v1/wait` | 游标阻塞等待 | 传 `{ ids?, batchId?, mode: 'any' \| 'all', after?, wakeOn?, timeoutMs? }`，任一或全部到达目标状态立即唤醒 |
| `POST /v1/cancel` | 取消任务 | 支持按 `runId` 或 `batchId` 一键取消（连带踢出排队中的工具调用） |
| `POST /v1/dispose` | 释放资源 | 支持按 `runId` 或 `batchId` 立刻释放 Agent 句柄与内存缓存 |

### Swarm Observatory 管理路由（已实现）

插件在宿主暴露 `webServer` 时，以 `auth: "required"` 注册以下仅 owner 可调用的管理路由（`/api/dsh-swarm/admin/*`）：

| 方法与路径 | 作用 |
|---|---|
| `GET /api/dsh-swarm/admin/status` | 返回观测快照（监听状态、socket 路径、PID/RSS、车道占用与排队、批次/独立任务、Token 汇总），并按运行时磁盘探测附带可选的 `mcpEntryPath`（MCP 入口不存在时省略，避免写死本机路径） |
| `POST /api/dsh-swarm/admin/lanes` | 热更新四类车道并发上限（1～64 整数）；提高上限时立即唤醒排队中的等待者 |
| `POST /api/dsh-swarm/admin/cancel` | 紧急取消全部活跃/排队任务，或按 `runId` / `batchId` 取消 |
| `POST /api/dsh-swarm/admin/dispose` | 紧急释放全部内存 Agent 句柄，或按 `runId` / `batchId` 释放 |
| `POST /api/dsh-swarm/admin/clear-history` | 从看板移除已释放的历史 run 及随之变空的 batch；已落盘的会话文件不会被删除 |

### Swarm Observatory 桌面侧边栏 UI（已实现）

`packages/plugin/src/client/client.js` 作为宿主 Web 客户端 bundle 注册（`main`、`sidebar.panellist`、`sidebar.panellist.trailing`、`plugins.bundle.config` 槽位，中英双语 `dshSwarm` 词典）：

- **左侧栏全局面板与图标**：`sidebar.panellist` 提供图标与可访问标签（`order: 20`），点击进入全高 `main` 面板。
- **活跃数角标**：`sidebar.panellist.trailing` 复用共享状态 store，仅在面板未自行轮询时低速兜底刷新。
- **观测与调控**：车道占用进度条、上限输入与保存、批次折叠与进度、独立任务/批次的一键取消与释放、应急「取消全部 / 释放全部」、清空已释放历史。
- **会话跳转**：已落盘并可复盘的 run 可一键在宿主中打开原生会话；已释放的纯内存会话会禁用跳转并给出提示。
- **MCP 快速接入**：按状态响应里的 `mcpEntryPath` 生成可复制的 `mcpServers` JSON；解析不到时回退到中性占位路径 `<path-to-dsh-swarm>/packages/mcp/src/index.ts`。

### 精简事件模型
每个 run 维护单调递增序号 `seq`，默认只对外暴露高价值事件（不把逐 token 细碎分片全塞进 MCP 污染上下文）：
- `run_started`
- `tool_started` / `tool_finished`（附带是否经过车道排队及排队耗时）
- `turn_completed`（含最终文本、用量 `usage`、步数、耗时）
- `run_failed` / `run_cancelled`

---

## 6. MCP 侧体验设计（延续 `codex-acp-mcp` 手感）

MCP 进程保持极薄，只向宿主（Antigravity 等）暴露 **2 个工具**：

1. **`js`（持久化 JS REPL）**
   - 预注入只读/受控的 `swarm` 客户端对象，变量跨调用持久保存，方便写 `Promise.all`、结果过滤、结构化汇总。
   - 底层通过极薄的 `ReplEngine` 接口（`packages/mcp/src/repl-engine.ts`）隔离具体 JS 引擎：当前使用成熟的 `quickjs-wasi`，未来若验证 `jillclimb` 的 Fuel 暂停/原位续跑收益显著，可平滑替换而不改动协议与客户端逻辑。
   - 常用方法：
     - `await swarm.health()` / `await swarm.models()`
     - `await swarm.run({ model, prompt, profile: 'none' })`（短任务可直接同步等结果）
     - `await swarm.spawn({ ... })`（立即返回 `{ runId }`，后台跑）
     - `await swarm.batch(tasks, { concurrency: 8 })`（返回 `{ batchId, runIds }`）
     - `await swarm.result(runId)` / `await swarm.results(batchId)`
     - `await swarm.cancel(id)` / `await swarm.dispose(id)`
2. **`wait_for_event`（独立于 REPL 的可续期等待工具）**
   - 避免长批量任务卡死 REPL 单次执行超时；
   - 支持等单个 `runId` 或整批 `batchId`，支持 `mode: 'any'`（**完成一个先收一个，流水线处理**）或 `mode: 'all'`（全部完成再唤醒）。

### 典型 REPL 使用手感示例

```js
// 1. 查看 BSH 当前配好的模型与车道状态
const models = await swarm.models()

// 2. 派 10 个 DeepSeek 只读小弟并发审 10 个目录（网络并发 8，但 rg 车道自动限流在 2）
const files = ['packages/core', 'packages/llm', 'packages/sdk', /* ... */]
const batch = await swarm.batch(
  files.map((dir) => ({
    provider: 'deepseek-gateway',
    model: 'deepseek-chat',
    profile: 'readonly',
    cwd: '/abs/path/to/repo',
    prompt: `Audit ${dir} for potential memory leaks and return JSON { dir, findings }.`,
    maxSteps: 10,
  })),
  { concurrency: 8 },
)

batch.batchId // 保存 batchId，接着用 wait_for_event 等全部或逐个回来，最后在 REPL 里聚合结果并 dispose
```

---

## 7. 建议目录结构（单仓双入口 + 共享协议）

把插件、MCP 客户端和共享协议类型放在同一个仓库 `dsh-swarm` 里，避免协议漂移：

```text
dsh-swarm/
├── DESIGN.md                  # 本设计稿
├── README.md / README.zh-CN.md # 英文 / 简体中文说明
├── LICENSE                    # MIT
├── package.json               # Bun workspace / scripts
├── packages/
│   ├── protocol/              # 共享协议类型与 Zod schema（请求/响应/事件/车道状态）
│   ├── plugin/                # 挂在 BSH Host 里的外部 Cordis 插件（BSH/Bun 优先）
│   │   ├── cordis.patch.yml   # 插件声明 + 专属轻量原生预设 swarm-native
│   │   ├── scripts/build.ts   # Bun.build 单文件打包到 lib/index.js
│   │   ├── locale/{en,zh}.json # 插件元信息本地化
│   │   ├── icon.svg
│   │   ├── src/
│   │   │   ├── index.ts       # 插件入口：inject = ['agents','llm','tools','systemPrompt','sessionData']
│   │   │   ├── host-types.ts  # 纯结构化宿主类型（零非 external @deepseek-ai/* 运行时导入）
│   │   │   ├── admin-routes.ts # Observatory 管理路由（owner-only）
│   │   │   ├── client/client.js # 桌面侧边栏观察面板客户端 bundle
│   │   │   ├── memory-session-data.ts # 纯内存数组型 SessionData（供 createFromData 零落盘运行）
│   │   │   ├── json-schema.ts # 轻量 JSON Schema 校验器
│   │   │   ├── structured-output.ts   # 作用域 structured_output 工具与两阶段提交
│   │   │   ├── lanes.ts       # 分级信号量队列（llm / io-light / search / exec-heavy）
│   │   │   ├── runner.ts      # SwarmManager：并发池、预设挂载、白名单、护栏与生命周期管理
│   │   │   └── server.ts      # Bun.serve({ unix }) 0600 /v1/* 路由实现
│   │   └── test/              # lanes / admin-routes / client-slots / swarm e2e 测试
│   └── mcp/                   # 极薄 Bun MCP 服务器（js REPL + wait_for_event）
│       └── src/
│           ├── index.ts       # MCP stdio 入口
│           ├── repl-engine.ts # ReplEngine 薄接口 + QuickJS-WASI 实现（为 jillclimb 预留扩展点）
│           ├── repl.ts        # 持久化 JS REPL 队列与超时重置封装
│           └── client.ts      # Unix Socket 客户端
└── skills/dsh-swarm/SKILL.md  # Agent 使用技能文档
```

---

## 8. BSH 源码核验结论 & 分阶段路线

### 已完成的 BSH 源码核验结论（全部基于 `beepseek-harness` 现状确认）

1. **AOT 外部插件运行时边界（关键约束）**
   - 核实 `scripts/build-aot-web-host.ts` 中 `AOT_THIN_WORKSPACE_EXTERNALS` 仅包含 15 个共享包：`@deepseek-ai/cordis`、`@deepseek-ai/cosmokit`、`@deepseek-ai/dsh-brand`、`@deepseek-ai/dsh-credentials`、`@deepseek-ai/dsh-error`、`@deepseek-ai/dsh-launch-environment`、`@deepseek-ai/dsh-llm`、`@deepseek-ai/dsh-scope`、`@deepseek-ai/dsh-storage`、`@deepseek-ai/dsh-timeout`、`@deepseek-ai/dsh-tools`、`@deepseek-ai/dsh-typert-protocol`、`@deepseek-ai/dsh-util-crypto`、`@deepseek-ai/dsh-util-values`、`@deepseek-ai/schemastery`（外加 `zod`）。
   - `@deepseek-ai/dsh-agent`、`@deepseek-ai/dsh-session`、`@deepseek-ai/dsh-session-data`、`@deepseek-ai/dsh-system-prompt`、`@deepseek-ai/dsh-sandbox-policy`、`@deepseek-ai/dsh-user-approval` **不在** external 白名单中。
   - **落地要求**：`dsh-swarm-plugin` 对白名单外的包**一律只用 `import type`**，运行时全部通过 Cordis `ctx`（`ctx.agents`、`ctx.llm`、`ctx.tools`、`ctx.systemPrompt`、`ctx.sessionData`、`ctx.sandboxPolicy`、`ctx.approval`）调用，确保 AOT 单例不分裂。
2. **主 Host 纯内存 `ephemeral` 会话与零副作用隔离**
   - 核实 `ctx.agents.createFromData(data, { agentOptions, signal, setup })` 在生产路径上只做结构化接口调用（无 `instanceof ArraySessionData` 校验），因此插件内可用 ~80 行实现一个绑定到 `ctx.sessionData` 的轻量数组型 `SessionData`（`MemorySessionData`），**彻底跳过 `session-persistence-jsonl` 与 `flock`**。
   - 核实 `session-controller/src/list.ts` 过滤掉了 `origin === 'subagent'` 与 `origin === 'side'`；且 `session-title` 仅对 `source.kind === 'user'` 触发自动标题 LLM 请求。使用 `source: { kind: 'dsh-swarm' }` 可天然零干扰。
3. **动态发现路由与模型（公开 API 已确认）**
   - 直接调用 `ctx.llm`（`@deepseek-ai/dsh-llm` 在 external 白名单内）：`ctx.llm.listProviders()`、`await ctx.llm.listModels(provider)`、`ctx.llm.getProviderOrder()`、`await ctx.llm.resolveModelInfo(provider, model)`。
4. **内置工具名与沙箱现状（已确认）**
   - 核实 `dsh-base` 挂载工具：`read`、`read_image`、`write`、`edit`、`apply_patch`、`grep`、`glob`、`bash`（非持久沙箱 `dsh-tool-bash`，非 PTY）、`web_search`、`web_fetch`。
   - 核实 `dsh-subagent` 的权限/沙箱固定写法（`approval/policy: 'never'` + `sandbox/mode`）与 `structured_output` 工具写法（`validateJsonSchemaValue` + `exec.concludeTurn()`），均可直接复刻复用。

### 真机冒烟验证结论（2026-12-23，实机 `dsh-web-aot` + AGY `dsh_swarm` MCP）
- **纯内存 `createFromData` 零副作用通过**：在常驻桌面 `dsh-web-aot` 上并发跑通 `profile: "none"`（0.88 s，355 input tokens）、`structured_output`（0.94 s，713 input tokens，精准返回 Schema JSON）与 `profile: "readonly"`（2.34 s，自动挂载 `swarm-native` 调用原生 `grep`/`read`），跑完 `dispose` 后 `activeRuns` 与 4 条车道全部归零，无桌面弹窗、无落盘文件、无侧边栏污染、0 个 PTC 子进程。
- **Cordis `inject` 约束实测确认**：外部插件入口必须显式声明 `inject = ["agents", "llm", "tools", "systemPrompt", "sessionData"]`，并在运行时用 `ctx.get("sessionData")` / `ctx.get("agentPresets")` 访问，避免 Cordis 报错 `cannot get property without inject`。

### 分阶段落地状态
- **Phase 1（MVP，纯推理 + 结构化输出集群）**：✅ 已完成并真机验证。
- **Phase 2（工具 + 车道限流 + 沙箱 + `swarm-native` 预设）**：✅ 已完成并真机验证。
- **Phase 3（Swarm Observatory 桌面面板 + 热车道调控 + 落盘历史管理）**：✅ 已实现——左侧栏全局面板与活跃角标、车道热更新、紧急取消/释放、清空已释放历史、MCP 接入片段、owner-only 管理路由。
- **Phase 4（可选扩展）**：按需演进——隔离模式一键拉起无头 BSH、以及未来可选的 `ReplEngine`（jillclimb）或独立 `dsh-ptc-runtime-jillclimb` 组合。
