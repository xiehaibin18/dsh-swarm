# dsh-swarm

English | [简体中文](./README.zh-CN.md)

**dsh-swarm** is a lightweight swarm orchestration bridge for **DeepSeek Harness (DSH)** and **BeepSeek Harness (BSH)**. It exposes the same persistent QuickJS REPL + long-poll wait ergonomics both **natively inside BSH/DSH sessions** (`swarm_js` + `swarm_wait`, zero MCP hop) and **over MCP** (`js` + `wait_for_event`) for external harnesses such as Antigravity and Codex. Built-in **progressive disclosure** automatically returns the core usage guide on the first discovery call and contextual tips on demand, so no per-harness skill file is required.

The repository is a Bun workspace containing four packages, an optional agent skill, and design notes.

## Architecture

```text
External MCP client (Antigravity / Codex)        BSH / DSH native session
        │  stdio: `js` & `wait_for_event`                 │  in-process: `swarm_js` & `swarm_wait`
        ▼                                                 │  (per-session QuickJS REPL + progressive guide)
dsh-swarm-mcp-server       packages/mcp                   │
        │  JSON over HTTP on 0600 UDS                     │
        ▼                                                 ▼
dsh-swarm-plugin           packages/plugin (external Cordis plugin in the host)
  ├─ native tools          `swarm_js` + `swarm_wait` (direct in-process SwarmManager dispatch)
  ├─ SwarmManager          run/batch pool, events, waiters, lifecycle
  ├─ LaneScheduler         llm · io-light · search · exec-heavy
  ├─ admin routes          /api/dsh-swarm/admin/* (owner-only web routes)
  └─ client bundle         desktop sidebar Observatory panel (web UI)
```

### Packages and files

| Path | Package name | Role |
|---|---|---|
| `packages/protocol` | `@herbin/dsh-swarm-protocol` | Shared Zod schemas, TypeScript types, tool descriptions, and progressive-disclosure guidance (`ProgressiveDisclosureTracker`, core/worker/structured-output tips). Defines request/response contracts, live `RunSnapshot` telemetry (`steps`, `toolCalls`, `toolErrors`, `lastTool`, `waitingLane`, `waitingMs`, `elapsedMs`, `idleMs`), events, lane names, tool profiles, `wait_input`, and `DEFAULT_SOCKET_RELATIVE_PATH = ".dsh/swarm.sock"`. |
| `packages/repl` | `@herbin/dsh-swarm-repl` | Shared QuickJS-WASI persistent REPL engine and progressive-disclosure wrapper (`open_swarm_repl`, `create_quickjs_engine_factory`, `format_help_response`) used by both `packages/plugin` (in-process) and `packages/mcp` (over UDS). |
| `packages/plugin` | `dsh-swarm-plugin` | External Cordis plugin mounted in a DSH/BSH host with `inject = ["agents", "llm", "tools", "systemPrompt", "sessionData"]`. Registers native BSH tools (`swarm_js` + `swarm_wait`) with per-session QuickJS REPLs, runs the `0600` Unix socket server, `SwarmManager`, lane scheduler, scoped `structured_output`, in-memory `MemorySessionData`, owner-only admin routes, and the Observatory web client. |
| `packages/mcp` | `dsh-swarm-mcp-server` | Thin Bun MCP stdio server exposing `js` (persistent QuickJS-WASI REPL with a frozen `swarm` object + progressive disclosure) and `wait_for_event`. |
| `skills/dsh-swarm/SKILL.md` | — | Optional quick-reference skill for external MCP harnesses (no longer strictly required thanks to built-in progressive disclosure). |
| `DESIGN.md` | — | Architecture rationale, host integration findings, and roadmap. |

**Plugin exports** (`packages/plugin/package.json`): `"." → ./lib/index.js`, `"./ptc-registry" → ./lib/ptc-registry.js`, `"./client" → ./lib/client.js`, `"./locale/*.json" → ./locale/*.json`, `"./icon" → ./icon.svg`; `lib/quickjs.wasm` is shipped alongside `lib/index.js` so native `swarm_js` runs out of the box with zero runtime `node_modules` resolution. `dsh.bundle.patch` is `./cordis.patch.yml`, `dsh.client.platform` is `"web"`, and `main` is `./lib/index.js`. `cordis.patch.yml` declares the `dsh-swarm` plugin plus two minimal agent presets: `swarm-native` (`@deepseek-ai/dsh-tool-registry-native` with explicit `allow` list, zero PTC subprocesses) and `swarm-ptc-bun` (`dsh-swarm-plugin/ptc-registry`, a restricted `PtcToolRegistry` using the host's native Bun `ptcRuntime`), each with `dsh-tool-fs`, `dsh-tool-fs-search`, `dsh-tool-bash`/`dsh-tool-pwsh`, and `dsh-tool-web`.

## Requirements

- **Runtime**: Bun (workspace scripts, `Bun.serve`, `Bun.build`, `bun test`). The host transport is a Unix Domain Socket, so run the host on macOS or Linux.
- **Host**: a running DSH or BSH host implementing the Cordis external-plugin contract used by `dsh-swarm-plugin`:
  - services on `ctx`: `agents` (`create`, optional `createFromData`), `llm` (`listProviders`, `listModels`, optional `getProviderOrder`), optional `sessionData`, optional `agentPresets.mount`, optional `agentDefaultModel`, optional `webServer` (needed only for Observatory admin routes);
  - per-agent context in `setup(agentCtx, agent)`: `tools` (`register`, `restrict`, `guard`, optional `getAll`), `systemPrompt` (`section`, optional `suppressRuntimeContext`), `get`, `on`;
  - hooks: `tools/execute`, `tools/post-execute`, `tools/result`, `agent/pre-step`, `session/event`, and optional `ctx.emit` for `dsp/mute-session`.
- **Model routing**: at least one LLM provider/model configured in the host, or an `agentDefaultModel` service. `provider` and `model` may be omitted on runs and are then resolved from the host default or the first available provider/model.
- **Dependencies**: `zod ^4.0.0`, `@modelcontextprotocol/sdk 1.32.0`, `quickjs-wasi 3.6.2`; dev tooling `@types/bun ^1.4.0` and `typescript ^5.8.3`.

**Compatibility**: the plugin targets the shared Cordis-based DSH/BSH host contract, with BeepSeek Harness (BSH, desktop/web AOT host) as the primary validated target. DSH hosts exposing the services and hooks above can load the same external plugin. `packages/plugin/src/host-types.ts` keeps every host contract type-only, so the plugin imports no `@deepseek-ai/*` runtime code and resolves host singletons through `ctx`.

## Install, build, and test

Run from the repository root:

```sh
bun install
bun run typecheck       # tsc --noEmit (protocol, plugin src/test, mcp src)
bun run test            # bun test --max-concurrency 1
bun run build:plugin    # bun run --cwd packages/plugin build
```

- `bun run build:plugin` invokes `packages/plugin/scripts/build.ts` (`bun run build` in that package): bundles `src/index.ts` (including `@herbin/dsh-swarm-repl` and `quickjs-wasi` glue) to `lib/index.js` with `sourcemap: "none"` (no machine paths embedded), copies `src/client/client.js` to `lib/client.js`, and copies `quickjs.wasm` to `lib/quickjs.wasm` (all `0644`). `lib/` is git-ignored.
- `packages/mcp` exposes `bun run start` → `bun src/index.ts`.
- Tests live in `packages/plugin/test`: `lanes.test.ts` (semaphore lanes, abort eviction, queue timeout), `admin-routes.test.ts` (owner auth, status/lanes/cancel/dispose/clear-history, hot lane wakeups), `client-slots.test.ts` (client bundle slot and locale registration), `native-tools.test.ts` (progressive disclosure lifecycle, BSH JSON Schema compliance, per-session native `swarm_js`/`swarm_wait` isolation, recursion guard, disposal cleanup, abort handling), and `swarm.e2e.test.ts` (plugin UDS + `SwarmClient` + QuickJS REPL, persisted and ephemeral modes, structured output, lane throttling, `maxSteps`, follow-up/cancel/dispose, clear-history).

## Quick start

1. Install dependencies and build the plugin (`bun install && bun run build:plugin`).
2. Load `dsh-swarm-plugin` as an external plugin in your DSH/BSH host (via `cordis.patch.yml` and the host's plugin bundle mechanism).
   - **Inside BSH/DSH sessions**: `swarm_js` and `swarm_wait` are registered natively out of the box—no MCP configuration or skill installation is needed! Start with `await swarm.health()` or `await swarm.models()` and the first tool response automatically includes the full usage guide.
   - **From external MCP clients** (Antigravity, Codex, etc.): the plugin also listens on `~/.dsh/swarm.sock` by default; point your MCP client at `packages/mcp/src/index.ts`:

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

Replace `/path/to/dsh-swarm` with the checkout path on your machine. The `env` block is optional: `DSH_SWARM_SOCKET` defaults to `~/.dsh/swarm.sock` (`join(homedir(), ".dsh/swarm.sock")`) for both the plugin and the MCP client. If you set it, point the plugin and the MCP server at the same socket path. In the desktop Observatory, the **Quick MCP setup** card generates this JSON for your host: the plugin resolves the sibling MCP entry at runtime and returns it as `mcpEntryPath` from `/api/dsh-swarm/admin/status`, falling back to the placeholder `<path-to-dsh-swarm>/packages/mcp/src/index.ts` when the checkout is not co-located.

### Running an isolated host

By default the MCP server talks to the long-lived desktop host (`~/.dsh/swarm.sock`), so swarm workers reuse its providers, models, and credentials. To isolate risky batches or test while restarting the main host, start a second headless DSH/BSH instance with the same plugin and set `DSH_SWARM_SOCKET` to its socket path for the MCP server (or pass `socketPath` to `SwarmClient`). No protocol or MCP code changes are required.

## Run modes and persistence

- **Persisted by default** (`ephemeral: false`): runs are saved by the host and created with `origin: "side"` when hidden, so they stay out of the desktop sidebar session list/search while remaining reviewable from the Swarm Observatory (one-click **Open session**). Pass `visible: true` to omit `origin` and surface the session in the desktop sidebar. Hidden runs also emit `dsp/mute-session` to suppress completion banners and unread badges.
- **Ephemeral pure-memory** (`ephemeral: true`): runs use `MemorySessionData` through `ctx.agents.createFromData` — zero disk I/O, no JSONL session persistence, header `origin: "side"`. Tool outputs are capped at 64,000 characters to protect host heap memory. After a terminal status, the in-memory handle is released after the idle TTL (default 10 minutes, configurable via `ephemeralTtlMs`) or on `dispose`; disposed ephemeral sessions can no longer be opened.
- **Common session metadata**: every run appends `approval/policy` (`{ policy: "never", source: "delegation" }`), `sandbox/mode` (`workspace-write` for `workspace`, otherwise `read-only`), and `plugin:dsh-swarm/meta` (`runId`, optional `batchId`/`label`, `profile`, `ephemeral`, `createdAt`). User messages use `source: { kind: "dsh-swarm" }`, avoiding desktop title-generation side effects.
- **Caller-driven limits & live visibility**: `maxSteps` and `timeoutMs` are **uncapped by default** (`null` in snapshots) and lane queueing does not time out automatically — both are enforced only when explicitly passed by the caller. Instead of guessing hard cutoffs, every `RunSnapshot` returned by `wait_for_event`, `result(runId)`, and `results(batchId)` exposes live `steps`, `maxSteps`, `timeoutMs`, `elapsedMs`, `idleMs`, `toolCalls`, `toolErrors`, `lastTool`, `lastToolLane`, `waitingLane`, `waitingMs`, `lastActivityAt`, and `usage` so the caller can decide whether to let a worker continue, `steer` it to wrap up, or `cancel` it.
- **History**: disposed runs stay briefly in the Observatory history and can be cleared with `POST /api/dsh-swarm/admin/clear-history` (which also removes batches that become empty). Persisted session files on disk are never deleted. `dispose` frees live handles; persisted runs remain viewable in the host.

## Tool profiles

`profile` defaults to `"none"`. Profiles control the mounted tools and sandbox mode.

| Profile | Allowed tools | Sandbox | Notes |
|---|---|---|---|
| `none` | none | `read-only` | Suppresses runtime context and injects a minimal `complete` system prompt (~350 input tokens); cheapest for reasoning, extraction, and JSON schema work. |
| `readonly` | `read`, `read_image`, `grep`, `glob` | `read-only` | Mounts the `swarm-native` preset and restricts the inherited tool set to the whitelist. |
| `workspace` | `read`, `read_image`, `grep`, `glob`, `edit`, `write`, `apply_patch`, `str_replace_editor`, `bash` | `workspace-write` | Mounts `swarm-native`; pass `cwd` for the workspace root. `bash` is the non-persistent sandboxed tool. |

`allowTools: string[]` overrides the profile whitelist (intersected with host registrations via `getRegistration()` or `getAll()`). Never list `"run_code"` in `allowTools` — list underlying tools (`read`, `grep`, `edit`, etc.) instead; under PTC runtimes, the whitelist constrains inner `tools.*` bindings. Orchestration and interactive tools not listed above stay blocked.

## Execution runtimes

`runtime` is optional and decoupled from `model`, `reasoningEffort`, and tool permissions (`profile` / `allowTools`). When omitted, existing behavior is preserved (`"none"` without tools, `"direct"` with tools).

| Runtime | Preset candidates (default) | Behavior |
|---|---|---|
| `none` | *(none)* | Zero tools; cannot be combined with `profile !== "none"` or non-empty `allowTools`. |
| `direct` | `swarm-native` | Direct native tool calls with zero PTC subprocesses; requires at least one tool. |
| `bun` | `swarm-ptc-bun`, `ptc` | BSH native Bun PTC (`run_code` + inner `tools.*`). |
| `psychoscript` | `swarm-ptc-psychoscript`, `ptc-psychoscript` | External Psychoscript PTC preset (provided by `dsh-ptc-runtimes`). |
| `jillclimb` | `swarm-ptc-jillclimb`, `ptc-jillclimb` | External jillclimb Rust PTC preset (provided by `dsh-ptc-runtimes`). |

- Preset mappings can be overridden via plugin config `runtimePresets` without modifying code.
- `GET /v1/health` (`health.runtimes`) reports live availability, resolved `presetId`, candidates, and any broken-preset diagnostic for every runtime.
- Requesting an unavailable or broken runtime fails immediately with `503 runtime_unavailable` — never silently downgrading to another runtime.
- In PTC mode, `swarm:instructions` keeps `tools:ptc-only` and `tools:sdk` while stripping desktop prompt sections via `system-prompt/assemble`; outer `run_code` bypasses resource lanes while inner `tools.*` calls remain throttled.
- Agent-local tool leaks (such as desktop `cua_run_code` or local shadows that bypass `tools.restrict`) are blocked across all paths: `none` and `direct` install a per-agent filtered native root plus a monotonic `tools.guard`; `swarm-ptc-bun` uses `dsh-swarm-plugin/ptc-registry` (matching `dsh-ptc-runtimes`'s restricted `WorkerRegistry`); and every runtime installs a monotonic execution guard.
- Isolated PTC runtimes (`psychoscript` / `jillclimb`) are acquired via `agentPresets.serviceFor(agent, "ptcRuntime")` right after preset mount (never falling back to the host root Bun `ptcRuntime`), retained per run, and released before `handle.dispose()` on `cancel`, timeout, TTL expiry, `dispose`, and `shutdown`.
- **Practical selection guide (defaults unchanged)**: keep `"none"` for pure reasoning/classification; keep default `"direct"` for small targeted reads, routine Explorer/Verifier checks, and workspace edits; explicitly pass `runtime: "jillclimb"` for multi-file or high-concurrency sharded reviews and large JSON/log aggregation (cuts uncached input ~30% vs `"direct"` at ~15 MiB/worker); reserve `"bun"` for tasks requiring host-permitted JS/TS modules.

When `schema` (a JSON Schema object) is supplied, a scoped `structured_output` tool is registered on the agent context and validated with the built-in validator; the final answer must come from a valid `structured_output` call (or `await tools.structured_output(...)` in PTC mode), which concludes the turn. Runs that finish without it fail.

## Resource lanes

Swarm worker tool calls are wrapped in a per-agent `tools/execute` middleware and routed through global semaphore lanes. Human desktop sessions are unaffected.

| Lane | Classified tools | Default limit |
|---|---|---|
| `llm` | Swarm run launch / follow-up turn admission (lease held while the turn runs) | 16 |
| `io-light` | `read`, `read_image`, `web_fetch` | 8 |
| `search` | `grep`, `glob`, `web_search` | 2 |
| `exec-heavy` | `bash`, `pwsh`, `write`, `edit`, `apply_patch`, `str_replace_editor`, and any unknown tool | 1 |

- `structured_output` and outer PTC `run_code` bypass lanes (inner `tools.*` calls dispatched by `run_code` are still throttled in their own lanes, preventing `exec-heavy` deadlocks).
- An `llm` lease is held from agent start until its turn settles (`whenIdle()`), so the lane also caps concurrent active swarm turns even when batch `concurrency` is higher (batch concurrency is capped at 32).
- Lane limits are integers from 1 to 64 and can be changed at runtime from the Observatory UI or `POST /api/dsh-swarm/admin/lanes`; increasing a limit immediately admits queued waiters.
- Queued tool calls honor the run's `AbortSignal`, so cancelling a run evicts its waiters without executing the body.
- Queue timeout defaults to `0` (disabled; `queueTimeoutMs` can be set to a positive ms value if desired). Waiting runs report live `waitingLane` and `waitingMs` in `RunSnapshot` and are evicted immediately on cancellation.

## Protocol endpoints (Unix Domain Socket)

Transport: `Bun.serve({ unix: socketPath })` with JSON bodies, socket mode `0600`, and routes prefixed with `/v1`.

| Method & path | Purpose |
|---|---|
| `GET /v1/health` | Host `pid`, `rssBytes`, `socketPath`, `activeRuns`, `trackedRuns`, `trackedBatches`, lane stats, and `runtimes` availability. |
| `GET /v1/models` | Providers and models available from the host LLM service. |
| `POST /v1/runs` | Create a run (201). Body: `create_run_input` — `prompt` required; optional `provider`, `model`, `reasoningEffort`, `maxTokens`, `system`, `label`, `profile`, `runtime`, `allowTools`, `schema`, `cwd`, `maxSteps`, `timeoutMs`, `ephemeral`, `visible`. |
| `GET /v1/runs/:id` | `RunSnapshot`: `runId`, `batchId`, `sessionId`, `label`, `provider`, `model`, `profile`, `runtime`, `presetId`, `ephemeral`, `status` (`queued` \| `running` \| `completed` \| `failed` \| `cancelled`), `steps`, timestamps, `text`, `structured?`, `usage?`, `error`, `disposed`. |
| `POST /v1/runs/:id/send` | `{ prompt, mode?: "followup" \| "steer" }` for a live, non-disposed run. |
| `POST /v1/batches` | Create a batch (201). Body: `{ tasks: create_run_input[], concurrency?: 1..32 (default 8), label? }`. Returns `BatchSnapshot` (`batchId`, counts, `runIds`, `runs`, `done`). |
| `GET /v1/batches/:id` | Current `BatchSnapshot`. |
| `POST /v1/wait` | Long-poll: `{ ids? \| batchId?, mode?: "any" \| "all" (default "any"), after?, wakeOn?: ["tool_started","tool_finished"], timeoutMs?: 0..1800000 (default 50000) }`. Returns `wokeReason` (`event` \| `terminal` \| `all_terminal` \| `timeout`), `cursor`, `events`, `runs`, `allDone`, and `nextCall` (or `null` when all targets are terminal). |
| `POST /v1/cancel` | `{ runId? \| batchId?, reason? }`; aborts active runs and evicts queued tool calls. |
| `POST /v1/dispose` | `{ runId? \| batchId? }`; releases agent handles and memory. |

Event kinds (each with monotonic `seq`): `run_started`, `tool_started`, `tool_finished`, `turn_completed`, `run_failed`, `run_cancelled`. Tool events include `toolName`, `lane`, `queuedMs`, and on finish `durationMs`/`isError`; `turn_completed` carries `text`, optional `structured`, `steps`, `usage`, and `durationMs`.

### Admin routes (host web server, owner-only)

When the host exposes `webServer`, the plugin registers `auth: "required"` exact routes and rejects non-owner principals with `403` (wrong HTTP methods return `405`). Bodies are limited to 64 KiB.

| Method & path | Purpose |
|---|---|
| `GET /api/dsh-swarm/admin/status` | Observatory snapshot: `listening`, `socketPath`, `pid`, `rssBytes`, `activeRuns`, `trackedRuns`, `trackedBatches`, `lanes`, `totals`, `batches`, `standaloneRuns` (each run adds `lastTool`, `lastToolLane`), plus optional `mcpEntryPath` resolved at runtime from `../../mcp/src/index.ts` next to the module (omitted when the file does not exist). |
| `POST /api/dsh-swarm/admin/lanes` | Hot-update any of `llm`, `io-light`, `search`, `exec-heavy` to integers 1–64; returns `{ lanes }`. |
| `POST /api/dsh-swarm/admin/cancel` | `{ all?: true }` or `{ runId? \| batchId?, reason? }`; returns `{ cancelledRunIds }`. |
| `POST /api/dsh-swarm/admin/dispose` | `{ all?: true }` or `{ runId? \| batchId? }`; returns `{ disposedRunIds }`. |
| `POST /api/dsh-swarm/admin/clear-history` | Removes disposed runs and now-empty batches from the view; returns `{ ok: true, clearedRunIds, clearedBatchIds }`. |

## Swarm Observatory

`packages/plugin/src/client/client.js` registers the desktop web client bundle under the module id `dsh-swarm-plugin` and injects `slots` and `locale`:

- `main` panel (`key: "dsh-swarm"`): full-height **Swarm Observatory**.
- `sidebar.panellist` (`id: "dsh-swarm"`, `order: 20`): sidebar glyph (`SwarmPanelIcon`, inline SVG) and localized label.
- `sidebar.panellist.trailing`: active-run badge backed by the shared status store.
- `plugins.bundle.config` (`key: "dsh-swarm-plugin"`): compact settings card that opens the dedicated panel.

Localized `dshSwarm` dictionaries are baked in for `zh` and `en`. The panel shows the socket path, host PID/RSS, active and tracked counts, token totals, resource lane occupancy bars with editable 1–64 limits and **Save limits**, live batches (collapsible, with progress and per-run metadata) and standalone runs, per-run and per-batch **Cancel** and **Dispose**, emergency **Cancel all** / **Dispose all**, **Clear disposed history**, **Open session** for persisted runs, and the **Quick MCP setup** snippet. Auto-refresh polls every 2.5 s while runs are active and every 8 s when idle; the sidebar badge polls in the background every 4 s while active and 10 s while idle, and only while no primary view is polling. The plugin also ships `locale/en.json` and `locale/zh.json` metadata (title/description) for the host plugin list.

## MCP tools and the `swarm` REPL

The MCP server exposes two tools over stdio:

- **`js`** — persistent QuickJS-WASI REPL (48 MiB memory limit) that injects a frozen global `swarm` object. Each call returns the last expression. Evaluations time out after 45 s; on timeout, bindings are reset and an `evaluationTimeout` hint is returned, and the next call gets a fresh REPL. Only `swarm` is available (no filesystem, shell, `fetch`, or imports). Wrap snippets in `{ ... }` blocks or assign to `globalThis.<name>` to avoid redeclaration errors.
- **`wait_for_event`** — standalone renewable long-poll outside the `js` queue. Input schema is `wait_input` (`ids` or `batchId`, `mode` `"any"`/`"all"`, `after` cursor, `wakeOn`, `timeoutMs` default 50 s, max 30 min). It returns structured content (`wokeReason`, `cursor`, `events`, `runs`, `allDone`, `nextCall`); follow `nextCall.arguments` to continue waiting.

`swarm` REPL methods (`repl_methods`):

| Method | Description |
|---|---|
| `help(method?)` | List methods or show usage for one method. |
| `health()` | Host health, active runs, and lane occupancy. |
| `models()` | Available providers and models. |
| `spawn(input)` | Start a run in the background and return its `RunSnapshot`. |
| `run(input)` | Start a run and wait synchronously inside `js` (capped at 35 s) for its final snapshot. |
| `batch(tasks, { concurrency?, label? }?)` | Launch a batch; returns `BatchSnapshot` with `batchId` and `runIds`. |
| `wait(waitInput)` | Short wait inside `js` (capped at 35 s); prefer `wait_for_event` for longer waits. |
| `result(runId)` | Current `RunSnapshot` for one run. |
| `results(batchId)` | Current `BatchSnapshot` with all run snapshots. |
| `send(runId, prompt, { mode? }?)` | Send a `followup` or `steer` turn to a live run. |
| `cancel(id, reason?)` | Cancel a `runId` or `batchId` (the `batch_` prefix targets a batch). |
| `dispose(id)` | Dispose a `runId` or `batchId` and release its in-memory agent scope. |

Example:

```js
const b = await swarm.batch(
  targets.map((dir) => ({
    provider: "deepseek-gateway",
    model: "deepseek-chat",
    profile: "readonly",
    cwd: "/abs/path/to/repo",
    prompt: `Audit ${dir} and report findings.`,
  })),
  { concurrency: 8, label: "repo-audit" },
);
globalThis.auditBatch = b.batchId;
({ batchId: b.batchId, runIds: b.runIds });
```

Then wait with `wait_for_event` (`{ "batchId": "...", "mode": "all", "timeoutMs": 50000 }`), inspect with `swarm.results(batchId)`, and call `swarm.dispose(batchId)` when done.

## Plugin configuration

`apply(ctx, config)` in `packages/plugin/src/index.ts` accepts:

| Option | Type | Default |
|---|---|---|
| `socketPath` | `string` | `process.env.DSH_SWARM_SOCKET` or `~/.dsh/swarm.sock` |
| `laneLimits` | `Partial<{ llm, "io-light", search, "exec-heavy" }>` | 16 / 8 / 2 / 1 |
| `ephemeralTtlMs` | `number` | 600000 (10 minutes) |
| `queueTimeoutMs` | `number` | `0` (disabled) |

Environment variable: `DSH_SWARM_SOCKET` overrides the default socket path for both the plugin and `SwarmClient`. `SwarmClientOptions.socketPath` takes precedence for the MCP client. Socket files are created with mode `0600` (parent directory `0700`) and removed on shutdown.

## License

MIT © 2026 xiehaibin18. See [LICENSE](./LICENSE).
