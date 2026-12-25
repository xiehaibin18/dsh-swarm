# dsh-swarm

[English](./README.md) | 简体中文

**dsh-swarm** 是面向 **DeepSeek Harness（DSH）** 与 **BeepSeek Harness（BSH）** 的轻量级集群智能体桥接系统。它同时在 **BSH/DSH 内部会话中提供零 MCP 的原生编码式工具**（`swarm_js` + `swarm_wait`）以及 **面向外部客户端（如 Antigravity / Codex）的 MCP 接口**（`js` + `wait_for_event`），两者共享同一套持久化 QuickJS-WASI REPL 与**渐进式披露指引**（首次调用 `swarm.health()` / `swarm.models()` 自动附带核心指南，首次使用工具工作者或 `schema` 时按需附带专项提示），无需为每个 harness 单独维护 skill。

本仓库是一个 Bun workspace，包含四个包、一份可选 Agent 技能文档和设计说明。

## 总体架构

```text
外部 MCP 客户端（Antigravity / Codex）          BSH / DSH 内部会话
        │  stdio：`js` 与 `wait_for_event`               │  进程内直连：`swarm_js` 与 `swarm_wait`
        ▼                                                │  （按会话隔离的 QuickJS REPL + 渐进式指引）
dsh-swarm-mcp-server        packages/mcp                 │
        │  通过 0600 UDS 传输 HTTP + JSON                 │
        ▼                                                ▼
dsh-swarm-plugin            packages/plugin（宿主内的外部 Cordis 插件）
  ├─ native tools           `swarm_js` + `swarm_wait`（内存直连 SwarmManager，零子进程）
  ├─ SwarmManager           run/batch 并发池、事件、等待者与生命周期
  ├─ LaneScheduler          llm · io-light · search · exec-heavy
  ├─ admin routes           /api/dsh-swarm/admin/*（仅 owner 可访问的 Web 路由）
  └─ client bundle          桌面侧边栏 Observatory 面板（Web UI）
```

### 包与文件

| 路径 | 包名 | 作用 |
|---|---|---|
| `packages/protocol` | `@herbin/dsh-swarm-protocol` | 共享的 Zod schema、TypeScript 类型、工具描述与渐进式指引引擎（`ProgressiveDisclosureTracker`、核心指南与按需专项提示）。定义请求/响应契约、实时 `RunSnapshot` 遥测（`steps`、`toolCalls`、`toolErrors`、`lastTool`、`waitingLane`、`waitingMs`、`elapsedMs`、`idleMs`）、事件、车道名称、工具预设档位、`wait_input` 以及 `DEFAULT_SOCKET_RELATIVE_PATH = ".dsh/swarm.sock"`。 |
| `packages/repl` | `@herbin/dsh-swarm-repl` | 共享的 QuickJS-WASI 持久化 REPL 引擎与渐进式披露包装器（`open_swarm_repl`、`create_quickjs_engine_factory`、`format_help_response`），同时供 `packages/plugin`（进程内）与 `packages/mcp`（经由 UDS）复用。 |
| `packages/plugin` | `dsh-swarm-plugin` | 挂载在 DSH/BSH 宿主中的外部 Cordis 插件，声明 `inject = ["agents", "llm", "tools", "systemPrompt", "sessionData"]`。直接向 BSH 普通会话注册原生工具 `swarm_js` + `swarm_wait`（每会话独立 REPL、防套娃拦截、随会话释放），并负责 `0600` Unix Socket 服务、`SwarmManager`、分级车道调度、作用域 `structured_output`、纯内存 `MemorySessionData`、仅 owner 可访问的管理路由以及 Observatory Web 客户端。 |
| `packages/mcp` | `dsh-swarm-mcp-server` | 极薄的 Bun MCP stdio 服务器，只暴露 `js`（注入冻结 `swarm` 对象与渐进式指引的持久化 QuickJS-WASI REPL）与 `wait_for_event` 两个工具。 |
| `skills/dsh-swarm/SKILL.md` | — | 面向外部 MCP 客户端的可选速查技能文档（内置渐进式披露后已非必需）。 |
| `DESIGN.md` | — | 架构设计说明、宿主集成核验结论与路线图。 |

**插件导出**（`packages/plugin/package.json`）：`"." → ./lib/index.js`、`"./ptc-registry" → ./lib/ptc-registry.js`、`"./client" → ./lib/client.js`、`"./locale/*.json" → ./locale/*.json`、`"./icon" → ./icon.svg`；`lib/quickjs.wasm` 会随 `lib/index.js` 一并产出，因此原生 `swarm_js` 装上插件即开箱可用，不依赖运行时外部 `node_modules`。`dsh.bundle.patch` 指向 `./cordis.patch.yml`，`dsh.client.platform` 为 `"web"`，`main` 为 `./lib/index.js`。`cordis.patch.yml` 声明 `dsh-swarm` 插件以及两个极简 Agent 预设：`swarm-native`（`@deepseek-ai/dsh-tool-registry-native` 配合显式 `allow`，零 PTC 子进程）和 `swarm-ptc-bun`（`dsh-swarm-plugin/ptc-registry` 受限 PTC 注册表，复用宿主原生 Bun `ptcRuntime`），两者仅装配 `dsh-tool-fs`、`dsh-tool-fs-search`、按平台启用的 `dsh-tool-bash`/`dsh-tool-pwsh` 与 `dsh-tool-web`。

## 环境要求

- **运行时**：Bun（workspace 脚本、`Bun.serve`、`Bun.build`、`bun test`）。宿主传输使用 Unix Domain Socket，请在 macOS 或 Linux 上运行宿主。
- **宿主**：运行中的 DSH 或 BSH 宿主，需实现 `dsh-swarm-plugin` 使用的 Cordis 外部插件契约：
  - `ctx` 上的服务：`agents`（`create`，可选 `createFromData`）、`llm`（`listProviders`、`listModels`，可选 `getProviderOrder`）、可选 `sessionData`、可选 `agentPresets.mount`、可选 `agentDefaultModel`、可选 `webServer`（仅 Observatory 管理路由需要）；
  - `setup(agentCtx, agent)` 中的 Agent 上下文：`tools`（`register`、`restrict`、`guard`，可选 `getAll`）、`systemPrompt`（`section`，可选 `suppressRuntimeContext`）、`get`、`on`；
  - 钩子：`tools/execute`、`tools/post-execute`、`tools/result`、`agent/pre-step`、`session/event`，以及用于 `dsp/mute-session` 的可选 `ctx.emit`。
- **模型路由**：宿主中至少配置了一个 LLM provider/model，或提供 `agentDefaultModel` 服务。run 可省略 `provider` 与 `model`，此时自动解析为宿主默认值或首个可用 provider/model。
- **依赖**：`zod ^4.0.0`、`@modelcontextprotocol/sdk 1.32.0`、`quickjs-wasi 3.6.2`；开发工具为 `@types/bun ^1.4.0` 与 `typescript ^5.8.3`。

**兼容性**：插件面向共享的 Cordis 风格 DSH/BSH 宿主契约，主要验证目标为 BeepSeek Harness（BSH，桌面/Web AOT 宿主）。只要 DSH 宿主提供上述服务与钩子，即可加载同一个外部插件。`packages/plugin/src/host-types.ts` 中的宿主契约全部为纯类型声明，插件不在运行时导入任何 `@deepseek-ai/*` 代码，所有宿主单例均通过 `ctx` 解析。

## 安装、构建与测试

在仓库根目录执行：

```sh
bun install
bun run typecheck       # tsc --noEmit（protocol、plugin 源码/测试、mcp 源码）
bun run test            # bun test --max-concurrency 1
bun run build:plugin    # bun run --cwd packages/plugin build
```

- `bun run build:plugin` 调用 `packages/plugin/scripts/build.ts`（即该包的 `bun run build`）：使用 `sourcemap: "none"` 将 `src/index.ts`（含 `@herbin/dsh-swarm-repl` 与 `quickjs-wasi` 胶水代码）打包为 `lib/index.js`（不嵌入本机路径），复制 `src/client/client.js` 为 `lib/client.js`，并复制 `quickjs.wasm` 为 `lib/quickjs.wasm`（权限均为 `0644`）。`lib/` 已被 git 忽略。
- `packages/mcp` 提供 `bun run start` → `bun src/index.ts`。
- 测试位于 `packages/plugin/test`：`lanes.test.ts`（信号量车道、取消即时移出、排队超时）、`admin-routes.test.ts`（owner 鉴权、status/lanes/cancel/dispose/clear-history、热更新车道唤醒）、`client-slots.test.ts`（客户端 bundle 槽位与词典注册）、`native-tools.test.ts`（渐进式披露生命周期、BSH JSON Schema 契约校验、每会话独立原生 `swarm_js`/`swarm_wait` 隔离、防套娃守卫、会话释放清理与取消中断）以及 `swarm.e2e.test.ts`（插件 UDS + `SwarmClient` + QuickJS REPL、落盘与纯内存模式、结构化输出、车道限流、`maxSteps`、追问/取消/释放、清空历史）。

## 快速开始

1. 安装依赖并构建插件（`bun install && bun run build:plugin`）。
2. 在 DSH/BSH 宿主中以外部插件方式加载 `dsh-swarm-plugin`（通过 `cordis.patch.yml` 与宿主的插件 bundle 机制）。
   - **在 BSH/DSH 内部会话中直接使用**：安装插件即原生注册 `swarm_js` 与 `swarm_wait`，**无需配置 MCP，也无需额外安装 skill**。首次调用 `await swarm.health()` 或 `await swarm.models()` 时，工具返回会自动附带完整的使用指南。
   - **从外部 MCP 客户端接入**（Antigravity、Codex 等）：插件默认同时监听 `~/.dsh/swarm.sock`，在客户端配置 `packages/mcp/src/index.ts` 即可：

```json
{
  "mcpServers": {
    "dsh_swarm": {
      "command": "bun",
      "args": ["/path/to/dsh-swarm/packages/mcp/src/index.ts"],
      "env": {
        "DSH_SWARM_SOCKET": "/path/to/swarm.sock"
      }
    }
  }
}
```

请将 `/path/to/dsh-swarm` 替换为你机器上的仓库检出路径。`env` 段可省略：插件与 MCP 客户端的 `DSH_SWARM_SOCKET` 默认均为 `~/.dsh/swarm.sock`（`join(homedir(), ".dsh/swarm.sock")`）。若显式设置，请确保插件与 MCP 服务器指向同一个 socket 路径。在桌面 Observatory 中，**MCP 快速接入**卡片会自动生成这段 JSON：插件在运行时解析同仓的 MCP 入口，并通过 `/api/dsh-swarm/admin/status` 的 `mcpEntryPath` 返回；若仓库未同机部署，则回退到占位路径 `<path-to-dsh-swarm>/packages/mcp/src/index.ts`。

### 隔离模式（独立无头宿主）

默认情况下 MCP 服务器连接常驻桌面宿主（`~/.dsh/swarm.sock`），集群工作者直接复用其 provider、模型与凭据。若需隔离高风险批量任务，或在重启主宿主期间继续测试，可再启动一个加载同款插件的独立无头 DSH/BSH 实例，并把 MCP 服务器的 `DSH_SWARM_SOCKET` 指向该实例的 socket（或向 `SwarmClient` 传入 `socketPath`）。协议与 MCP 代码无需任何改动。

## 运行模式与持久化

- **默认落盘持久化**（`ephemeral: false`）：run 由宿主保存；隐藏 run 创建时带 `origin: "side"`，因此不会出现在桌面侧边栏的会话列表/搜索中，但仍可在 Swarm Observatory 中一键 **查看会话** 复盘完整轨迹。传入 `visible: true` 可省略 `origin`，让会话直接出现在桌面侧边栏。隐藏 run 还会发出 `dsp/mute-session` 事件，避免桌面端弹出完成横幅或未读角标。
- **按需纯内存**（`ephemeral: true`）：run 通过 `ctx.agents.createFromData` 使用 `MemorySessionData` —— 零磁盘 I/O、不写 JSONL 会话文件，header 仍带 `origin: "side"`。工具输出会被截断到 64,000 字符以保护宿主堆内存。进入终态后，内存句柄会在空闲 TTL（默认 10 分钟，可通过 `ephemeralTtlMs` 配置）到期或 `dispose` 时释放；已释放的纯内存会话不能再打开。
- **公共会话元数据**：每个 run 都会追加 `approval/policy`（`{ policy: "never", source: "delegation" }`）、`sandbox/mode`（`workspace` 档位为 `workspace-write`，其余为 `read-only`）以及 `plugin:dsh-swarm/meta`（`runId`、可选 `batchId`/`label`、`profile`、`ephemeral`、`createdAt`）。用户消息使用 `source: { kind: "dsh-swarm" }`，避免触发桌面端自动标题生成等副作用。
- **由调用方决断的限制与实时观测**：`maxSteps` 与 `timeoutMs` **默认均不设上限**（快照中为 `null`），资源车道排队也不自动超时强杀，仅在调用方显式传入时生效。每次 `wait_for_event`、`result(runId)` 与 `results(batchId)` 返回的 `RunSnapshot` 都会实时携带 `steps`、`maxSteps`、`timeoutMs`、`elapsedMs`、`idleMs`、`toolCalls`、`toolErrors`、`lastTool`、`lastToolLane`、`waitingLane`、`waitingMs`、`lastActivityAt` 和 `usage`，方便调用方透明观察进度并自行决定继续等待、`steer` 收尾或 `cancel`。
- **历史记录**：已释放（disposed）的 run 会短暂保留在看板历史中，可通过 `POST /api/dsh-swarm/admin/clear-history` 清除（同时移除随之变空的 batch）。已落盘的会话文件永远不会被删除。`dispose` 只释放活跃句柄；落盘 run 仍可在宿主中查看。

## 工具预设档位

`profile` 默认为 `"none"`。档位决定挂载的工具与沙箱模式。

| 档位 | 允许的工具 | 沙箱 | 说明 |
|---|---|---|---|
| `none` | 无 | `read-only` | 抑制运行时上下文，仅注入极简的 `complete` 系统提示词（约 350 input tokens）；最适合纯推理、抽取与 JSON Schema 任务，成本最低。 |
| `readonly` | `read`, `read_image`, `grep`, `glob` | `read-only` | 挂载 `swarm-native` 预设，并把继承的工具集裁剪到白名单。 |
| `workspace` | `read`, `read_image`, `grep`, `glob`, `edit`, `write`, `apply_patch`, `str_replace_editor`, `bash` | `workspace-write` | 挂载 `swarm-native`；请传入 `cwd` 指定工作区根目录。`bash` 为非持久化沙箱工具。 |

`allowTools: string[]` 可覆盖档位白名单（优先通过 `getRegistration()` 与宿主注册工具取交集）。不要在 `allowTools` 中填写保留入口 `"run_code"`——只需列出底层工具名（如 `read`、`grep`、`edit`）；在 PTC 运行环境下，白名单同时约束 `run_code` 内部的 `tools.*` 绑定。上表之外的编排类与交互类工具保持屏蔽。

## 执行运行环境（`runtime`）

`runtime` 为可选字段，与 `model`、`reasoningEffort`、工具权限（`profile` / `allowTools`）正交解耦。省略时完全保持既有行为（无工具时为 `"none"`，有工具时为 `"direct"`）。

| 逻辑标识 | 默认候选预设 ID | 说明 |
|---|---|---|
| `none` | *（无）* | 零工具；不可与 `profile !== "none"` 或非空 `allowTools` 同时使用。 |
| `direct` | `swarm-native` | 原生工具直调，零 PTC 子进程；至少需配置一个工具。 |
| `bun` | `swarm-ptc-bun`, `ptc` | BSH 原生 Bun PTC（`run_code` + 内部 `tools.*`）。 |
| `psychoscript` | `swarm-ptc-psychoscript`, `ptc-psychoscript` | 外部 Psychoscript PTC 预设（由 `dsh-ptc-runtimes` 插件提供）。 |
| `jillclimb` | `swarm-ptc-jillclimb`, `ptc-jillclimb` | 外部 jillclimb Rust PTC 预设（由 `dsh-ptc-runtimes` 插件提供）。 |

- 可通过插件配置 `runtimePresets` 覆盖任意逻辑运行环境的预设 ID 映射，无需改代码。
- `GET /v1/health`（`health.runtimes`）实时回报每个运行环境的可用性、解析出的 `presetId`、候选列表及损坏诊断。
- 显式请求未安装或损坏的运行环境时立即返回 `503 runtime_unavailable`，绝不自动降级到其他引擎。
- PTC 模式下通过 `system-prompt/assemble` 仅保留 `swarm:instructions`、`tools:ptc-only` 与 `tools:sdk`，自动滤除桌面冗余提示词；外层 `run_code` 不占用资源车道，内部 `tools.*` 仍按原车道限流。
- 针对 `tools.restrict` 不拦截 Agent 本级注册项（如桌面 `cua_run_code` 或同名伪造工具）的宿主行为：`none` 与 `direct` 路径在 Agent 作用域安装精确过滤的原生 Root 及单调 `tools.guard`；`swarm-ptc-bun` 使用 `dsh-swarm-plugin/ptc-registry`（与 `dsh-ptc-runtimes` 的受限 `WorkerRegistry` 对齐）；所有运行环境均叠加单调执行守卫。
- 隔离 PTC 运行时（`psychoscript` / `jillclimb`）在预设挂载后立即通过 `agentPresets.serviceFor(agent, "ptcRuntime")` 获取并绑定到 run（绝不回退到宿主原生 Bun 实例），并在 `cancel`、超时、空闲 TTL 到期、`dispose` 与 `shutdown` 时于 `handle.dispose()` 解绑之前释放。
- **按场景显式选型建议（默认行为不变）**：纯推理/分类保持 `"none"`；小窗口定向读取、常规 Explorer/Verifier 与工作区修改保持默认 `"direct"`（零子进程）；多文件深度审阅、高并发分片审阅或大体积 JSON/日志聚合可显式传入 `runtime: "jillclimb"`（较 `"direct"` 稳定降低约 30% 普通输入 Token，每 Worker 仅约 15 MiB）；仅在确实需要宿主获准的 JS/TS 模块能力时选用 `"bun"`。

传入 `schema`（JSON Schema 对象）时，会在 Agent 上下文注册作用域 `structured_output` 工具并由内置校验器校验；最终答案必须来自一次合法的 `structured_output` 调用（PTC 模式下为 `await tools.structured_output(...)`），该调用会结束当前轮次。未调用即结束的 run 会被判为失败。

## 资源车道

集群工作者的工具调用会被每 Agent 的 `tools/execute` 中间件包裹，并路由到全局信号量车道。人类桌面会话完全不受影响。

| 车道 | 归类的工具 | 默认上限 |
|---|---|---|
| `llm` | 集群 run 启动 / 追问轮次准入（租约占用至该轮次结束） | 16 |
| `io-light` | `read`、`read_image`、`web_fetch` | 8 |
| `search` | `grep`、`glob`、`web_search` | 2 |
| `exec-heavy` | `bash`、`pwsh`、`write`、`edit`、`apply_patch`、`str_replace_editor` 以及任何未知工具 | 1 |

- `structured_output` 与 PTC 外层 `run_code` 不经过车道（`run_code` 内部调用的 `tools.*` 仍按各自工具名走对应车道，避免 `exec-heavy` 死锁）。
- `llm` 车道租约从 Agent 启动一直占用到该轮次结束（`whenIdle()`），因此即使批次 `concurrency` 更高，它同时也会限制并发活跃的集群轮次（批次并发上限为 32）。
- 车道上限为 1～64 的整数，可在运行时通过 Observatory UI 或 `POST /api/dsh-swarm/admin/lanes` 调整；提高上限会立即唤醒排队中的等待者。
- 排队中的工具调用会响应 run 的 `AbortSignal`，因此取消 run 会立刻把等待者移出队列，且不会执行工具函数。
- 排队超时默认 `0`（不自动因排队时间强杀；需要时可为 `queueTimeoutMs` 配置正整数毫秒值）。排队中的 run 会在 `RunSnapshot` 中实时暴露 `waitingLane` 与 `waitingMs`，并在任务取消时立即移出队列。

## 协议端点（Unix Domain Socket）

传输：`Bun.serve({ unix: socketPath })`，JSON 请求体，socket 权限 `0600`，所有路由以 `/v1` 为前缀。

| 方法与路径 | 作用 |
|---|---|
| `GET /v1/health` | 返回宿主 `pid`、`rssBytes`、`socketPath`、`activeRuns`、`trackedRuns`、`trackedBatches`、各车道状态与 `runtimes` 可用性。 |
| `GET /v1/models` | 宿主 LLM 服务当前可用的 provider 与 model。 |
| `POST /v1/runs` | 创建单个 run（201）。请求体为 `create_run_input`：`prompt` 必填；可选 `provider`、`model`、`reasoningEffort`、`maxTokens`、`system`、`label`、`profile`、`runtime`、`allowTools`、`schema`、`cwd`、`maxSteps`、`timeoutMs`、`ephemeral`、`visible`。 |
| `GET /v1/runs/:id` | 返回 `RunSnapshot`：`runId`、`batchId`、`sessionId`、`label`、`provider`、`model`、`profile`、`runtime`、`presetId`、`ephemeral`、`status`（`queued` \| `running` \| `completed` \| `failed` \| `cancelled`）、`steps`、时间戳、`text`、`structured?`、`usage?`、`error`、`disposed`。 |
| `POST /v1/runs/:id/send` | 对仍存活且未释放的 run 发送 `{ prompt, mode?: "followup" \| "steer" }`。 |
| `POST /v1/batches` | 创建批次（201）。请求体：`{ tasks: create_run_input[], concurrency?: 1..32（默认 8）, label? }`。返回 `BatchSnapshot`（`batchId`、各类计数、`runIds`、`runs`、`done`）。 |
| `GET /v1/batches/:id` | 返回当前 `BatchSnapshot`。 |
| `POST /v1/wait` | 长轮询：`{ ids? \| batchId?, mode?: "any" \| "all"（默认 "any"）, after?, wakeOn?: ["tool_started","tool_finished"], timeoutMs?: 0..1800000（默认 50000） }`。返回 `wokeReason`（`event` \| `terminal` \| `all_terminal` \| `timeout`）、`cursor`、`events`、`runs`、`allDone` 与 `nextCall`（全部目标终态时为 `null`）。 |
| `POST /v1/cancel` | `{ runId? \| batchId?, reason? }`；中止活跃 run 并即时移出排队中的工具调用。 |
| `POST /v1/dispose` | `{ runId? \| batchId? }`；释放 Agent 句柄与内存。 |

事件类型（均带单调递增 `seq`）：`run_started`、`tool_started`、`tool_finished`、`turn_completed`、`run_failed`、`run_cancelled`。工具事件包含 `toolName`、`lane`、`queuedMs`，结束时附带 `durationMs`/`isError`；`turn_completed` 携带 `text`、可选 `structured`、`steps`、`usage` 与 `durationMs`。

### 管理路由（宿主 Web 服务器，仅 owner 可访问）

宿主暴露 `webServer` 时，插件注册 `auth: "required"` 的精确路由；非 owner 主体返回 `403`，错误的 HTTP 方法返回 `405`。请求体上限 64 KiB。

| 方法与路径 | 作用 |
|---|---|
| `GET /api/dsh-swarm/admin/status` | 返回观测快照：`listening`、`socketPath`、`pid`、`rssBytes`、`activeRuns`、`trackedRuns`、`trackedBatches`、`lanes`、`totals`、`batches`、`standaloneRuns`（每个 run 额外含 `lastTool`、`lastToolLane`），并附带可选的 `mcpEntryPath` —— 运行时按模块旁的 `../../mcp/src/index.ts` 探测，文件不存在时省略该字段。 |
| `POST /api/dsh-swarm/admin/lanes` | 热更新 `llm`、`io-light`、`search`、`exec-heavy` 任一上限（1–64 的整数）；返回 `{ lanes }`。 |
| `POST /api/dsh-swarm/admin/cancel` | `{ all?: true }` 或 `{ runId? \| batchId?, reason? }`；返回 `{ cancelledRunIds }`。 |
| `POST /api/dsh-swarm/admin/dispose` | `{ all?: true }` 或 `{ runId? \| batchId? }`；返回 `{ disposedRunIds }`。 |
| `POST /api/dsh-swarm/admin/clear-history` | 从看板移除已释放的 run 及随之变空的批次；返回 `{ ok: true, clearedRunIds, clearedBatchIds }`。 |

## Swarm Observatory 面板

`packages/plugin/src/client/client.js` 以模块 id `dsh-swarm-plugin` 注册桌面 Web 客户端 bundle，并注入 `slots` 与 `locale`：

- `main` 面板（`key: "dsh-swarm"`）：全高的 **Swarm Observatory**。
- `sidebar.panellist`（`id: "dsh-swarm"`，`order: 20`）：左侧栏字形图标（`SwarmPanelIcon`，内联 SVG）与本地化标签。
- `sidebar.panellist.trailing`：由共享状态 store 驱动的活跃任务角标。
- `plugins.bundle.config`（`key: "dsh-swarm-plugin"`）：可打开独立面板的紧凑设置卡片。

内置 `zh` 与 `en` 两套 `dshSwarm` 词典。面板展示 socket 路径、宿主 PID/RSS、活跃与跟踪计数、累计 Token、带 1–64 可编辑上限与 **保存上限** 的车道占用进度条、可折叠的实时批次（进度与每个 run 的元数据）与独立任务、按 run/按批次的 **取消** 与 **释放**、应急 **取消全部** / **释放全部**、**清空已释放历史**、落盘 run 的 **查看会话**，以及 **MCP 快速接入** 片段。自动刷新在存在活跃任务时每 2.5 s 轮询、空闲时每 8 s 轮询；左侧栏角标仅在主视图未自行轮询时后台轮询（活跃 4 s / 空闲 10 s）。插件另附 `locale/en.json` 与 `locale/zh.json` 元数据（标题/描述）供宿主插件列表展示。

## MCP 工具与 `swarm` REPL

MCP 服务器通过 stdio 暴露两个工具：

- **`js`** —— 持久化 QuickJS-WASI REPL（内存上限 48 MiB），注入冻结的全局 `swarm` 对象。每次调用返回最后一个表达式的值。单次求值 45 s 超时；超时会重置绑定并返回 `evaluationTimeout` 提示，下一次调用获得新的 REPL。REPL 内只有 `swarm` 可用（无文件系统、shell、`fetch` 或 import）。为避免重复声明错误，请把片段包在 `{ ... }` 块中，或赋值到 `globalThis.<name>`。
- **`wait_for_event`** —— 独立于 `js` 队列的可续期长轮询工具。输入 schema 为 `wait_input`（`ids` 或 `batchId`、`mode` 为 `"any"`/`"all"`、`after` 游标、`wakeOn`、`timeoutMs` 默认 50 s、最大 30 分钟）。返回结构化内容（`wokeReason`、`cursor`、`events`、`runs`、`allDone`、`nextCall`）；按 `nextCall.arguments` 继续等待即可。

`swarm` REPL 方法（`repl_methods`）：

| 方法 | 说明 |
|---|---|
| `help(method?)` | 列出全部方法，或查看某个方法的用法。 |
| `health()` | 宿主健康状态、活跃 run 数与车道占用。 |
| `models()` | 可用的 provider 与 model。 |
| `spawn(input)` | 后台启动一个 run，并返回其 `RunSnapshot`。 |
| `run(input)` | 启动一个 run，并在 `js` 内同步等待（上限 35 s）直到拿到最终快照。 |
| `batch(tasks, { concurrency?, label? }?)` | 启动一个批次；返回包含 `batchId` 与 `runIds` 的 `BatchSnapshot`。 |
| `wait(waitInput)` | 在 `js` 内短等待（上限 35 s）；更长等待请改用 `wait_for_event`。 |
| `result(runId)` | 获取单个 run 的当前 `RunSnapshot`。 |
| `results(batchId)` | 获取当前 `BatchSnapshot` 及全部 run 快照。 |
| `send(runId, prompt, { mode? }?)` | 向存活 run 追加 `followup` 或 `steer` 轮次。 |
| `cancel(id, reason?)` | 取消 `runId` 或 `batchId`（`batch_` 前缀表示按批次处理）。 |
| `dispose(id)` | 释放 `runId` 或 `batchId`，回收其内存中的 Agent 作用域。 |

示例：

```js
const b = await swarm.batch(
  targets.map((dir) => ({
    provider: "deepseek-gateway",
    model: "deepseek-chat",
    profile: "readonly",
    cwd: "/abs/path/to/repo",
    prompt: `审计 ${dir} 并汇总发现。`,
  })),
  { concurrency: 8, label: "repo-audit" },
);
globalThis.auditBatch = b.batchId;
({ batchId: b.batchId, runIds: b.runIds });
```

随后用 `wait_for_event`（`{ "batchId": "...", "mode": "all", "timeoutMs": 50000 }`）等待，用 `swarm.results(batchId)` 查看结果，完成后调用 `swarm.dispose(batchId)`。

## 插件配置

`packages/plugin/src/index.ts` 中的 `apply(ctx, config)` 支持：

| 配置项 | 类型 | 默认值 |
|---|---|---|
| `socketPath` | `string` | `process.env.DSH_SWARM_SOCKET` 或 `~/.dsh/swarm.sock` |
| `laneLimits` | `Partial<{ llm, "io-light", search, "exec-heavy" }>` | 16 / 8 / 2 / 1 |
| `ephemeralTtlMs` | `number` | 600000（10 分钟） |
| `queueTimeoutMs` | `number` | `0`（不限制） |

环境变量：`DSH_SWARM_SOCKET` 会同时覆盖插件与 `SwarmClient` 的默认 socket 路径；MCP 客户端优先使用 `SwarmClientOptions.socketPath`。socket 文件权限为 `0600`（父目录 `0700`），关停时会被删除。

## 许可证

MIT © 2026 xiehaibin18。详见 [LICENSE](./LICENSE)。
