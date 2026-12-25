---
name: dsh-swarm
description: >-
  Use the dsh_swarm MCP server (persistent QuickJS REPL `js` and standalone
  `wait_for_event` tool) to dispatch parallel multi-model swarm batches,
  sharded codebase audits, structured JSON extractions, or cross-model
  verification through the local DeepSeek Harness / BeepSeek Harness (DSH/BSH)
  host with persisted-by-default runs hidden from the desktop sidebar list/search
  (`origin: 'side'`, reviewable anytime from the Swarm Observatory), opt-in
  pure-memory `ephemeral: true` runs, and resource-lane throttling. Use
  dsh-acp instead for single-session interactive coding or desktop session
  inspection.
---

# DSH Swarm MCP Usage Guide

The `dsh_swarm` MCP server connects to the local `dsh-swarm-plugin` inside the running DSH/BSH Host over a `0600` Unix Domain Socket (`~/.dsh/swarm.sock`, or `DSH_SWARM_SOCKET`). Inside BSH/DSH sessions themselves, `dsh-swarm-plugin` also registers native `swarm_js` and `swarm_wait` tools directly in-process (no MCP required). Both surfaces share built-in **progressive disclosure**: the first discovery call (`swarm.health()` / `swarm.models()`) automatically returns the core guide, and `await swarm.help("guide")` re-displays the full guide anytime (e.g. after context compaction). It exposes two tools:

- **`js`** (or native **`swarm_js`**): Persistent QuickJS WebAssembly REPL injecting a frozen `swarm` global object (45 s per-call limit; bindings persist across calls on the same session/connection).
- **`wait_for_event`** (or native **`swarm_wait`**): Standalone renewable long-polling observer outside the `js` queue (default 50 s, up to 30 min). Supports `mode: "any"` (pipelined wakeup as each run finishes) or `mode: "all"` (wake when every target run is terminal).

## Quick Workflow

1. **Inspect host load, lanes, and configured models**:
   ```js
   await swarm.help()
   await swarm.health()
   await swarm.models()
   ```

2. **Launch a parallel batch (or single `spawn` / short sync `run`)**:
   ```js
   {
     const b = await swarm.batch(
       targets.map((dir) => ({
         provider: "deepseek-account", // or any provider from swarm.models()
         model: "deepseek-flash",
         profile: "readonly", // "none" (default) | "readonly" | "workspace"
         cwd: "/abs/path/to/repo",
         // maxSteps and timeoutMs are optional and uncapped by default; pass them only when you want a hard cap.
         prompt: `Audit ${dir} and report findings via structured_output.`,
         schema: {
           type: "object",
           properties: {
             dir: { type: "string" },
             findings: { type: "array", items: { type: "string" } },
           },
           required: ["dir", "findings"],
           additionalProperties: false,
         },
       })),
       { concurrency: 8, label: "repo-audit" },
     );
     globalThis.auditBatchId = b.batchId;
     ({ batchId: b.batchId, runIds: b.runIds });
   }
   ```
   - **`profile: "none"`** (default): zero tools, minimal prompt (~350 input tokens), fastest and cheapest for pure reasoning, classification, or JSON extraction.
   - **`profile: "readonly"`**: restricts to `read`, `read_image`, `grep`, `glob` (mounts `swarm-native` by default).
   - **`profile: "workspace"`**: adds `edit`, `write`, `apply_patch`, `bash` (sandboxed `workspace-write`, non-persistent). Always pass `cwd`.
   - **`runtime`** (optional, orthogonal to `model`, `reasoningEffort`, and `profile`): `"none"` | `"direct"` (`swarm-native`, zero PTC) | `"bun"` (BSH native Bun PTC) | `"psychoscript"` (external Psychoscript PTC) | `"jillclimb"` (external jillclimb PTC). Omit to preserve existing defaults; inspect `health.runtimes` from `await swarm.health()` first. Selecting an unavailable runtime fails immediately without downgrading.
   - **`maxSteps` and `timeoutMs` are uncapped by default** (`null` in snapshots) and lane queueing does not time out automatically. Every `wait_for_event`, `swarm.result(runId)`, and `swarm.results(batchId)` snapshot reports live `steps`, `elapsedMs`, `idleMs`, `toolCalls`, `toolErrors`, `lastTool`, `lastToolLane`, `waitingLane`, `waitingMs`, and `usage` so you can judge worker health yourself and intervene via `steer` or `cancel`. Pass `maxSteps` or `timeoutMs` only when you explicitly want an automatic hard cutoff.
   - Use `allowTools: [...]` to fine-tune the whitelist (list inner tool names, never `"run_code"`). Runs are **persisted by default** (`ephemeral: false`) with `origin: "side"` (hidden from the desktop sidebar session list/search, yet clickable anytime from the Swarm Observatory to inspect the full workflow). Pass `ephemeral: true` for zero-disk throwaway pure-memory runs, or `visible: true` to also show a persisted run in the desktop sidebar.

3. **Wait outside `js` with `wait_for_event`**:
   ```json
   { "batchId": "<batchId>", "mode": "all", "timeoutMs": 50000 }
   ```
   - Use `"mode": "any"` with `"after": <cursor>` to stream and aggregate results as each worker completes.
   - Optionally set `"wakeOn": ["tool_started", "tool_finished"]` to observe tool/lane progress.
   - On timeout or partial wakeup, follow `nextCall.arguments`. Use `swarm.run(...)` or `swarm.wait(...)` inside `js` only for short waits (≤ 35 s).

4. **Inspect, follow up, cancel, and dispose**:
   ```js
   await swarm.results(batchId)
   await swarm.result(runId)
   await swarm.send(runId, "Refine item 2.", { mode: "followup" }) // or "steer"
   await swarm.cancel(batchId) // accepts batchId or runId
   await swarm.dispose(batchId) // always dispose live agent handles when done (persisted logs remain viewable)
   ```

## Budget, Reasoning & Prompting Guidelines

- **Match `reasoningEffort` to task difficulty**: Avoid defaulting every batch worker to `"high"` — high reasoning easily doubles step latency (7–25 s/step). Prefer omitting `reasoningEffort` or using `"medium"` for mechanical cleanups, doc authoring, repo audits, and template edits; reserve `"high"` for hard debugging, tricky algorithms, or deep design reviews.
- **Pick `runtime` by workload (defaults stay `"none"` / `"direct"`)**: Check `health.runtimes` first (unavailable runtimes fail with `503` without downgrading):
  - **`"none"`**: zero tools, minimal prompt — best for pure reasoning, classification, scoring, or text-only JSON extraction.
  - **`"direct"`** (default for tool workers): native tool calls, zero PTC subprocesses, fewest round-trips — best for targeted small reads, routine Explorer/Verifier checks, and workspace edits.
  - **`"jillclimb"`** (external Rust PTC — restricted TypeScript `run_code` + `tools.*` only; no Node/Bun APIs, filesystem, or imports; bounded fuel/memory): ~15 MiB/worker and ~30% lower uncached input tokens via in-script filtering — best for multi-file deep reviews, high-concurrency sharded reviews, and large JSON/log aggregation.
  - **`"bun"`** (host native Bun PTC, ~50 MiB/worker): heavier RAM than `"jillclimb"`; reserve for tasks genuinely needing host-permitted JS/TS runtime or module capabilities.
  - **`"psychoscript"`** (external Bun-subprocess TS interpreter — `tools.*` only; no Node/Bun APIs, filesystem, or imports): fast warm calls/async aggregation, but highest RAM (~90 MiB/worker) — avoid for high-concurrency short reviews; consider only for low-concurrency, long-lived multi-turn orchestration.
- **Avoid premature hard cutoffs**: Omit `timeoutMs` and `maxSteps` by default so productive workers are not killed right before finishing. Rely on `wait_for_event` heartbeats (50 s) to monitor live progress instead of guessing a tight 5–6 minute wall-clock limit.
- **Scope each worker tightly**: Keep each `workspace` worker focused on a bounded slice (typically 1–5 files or one clear objective). For large multi-stage work (audit + refactor + bilingual docs + tests), split into a `readonly` planning pass followed by focused `workspace` workers rather than stuffing everything into one worker.
- **Observe live worker health and intervene deliberately**: On each `wait_for_event` wakeup (or `swarm.results(batchId)`), inspect each worker's `elapsedMs`, `idleMs`, `steps`, `toolCalls`, `toolErrors`, `lastTool`, `waitingLane`, `waitingMs`, and `usage`. If a worker is progressing cleanly (`toolErrors: 0`, low `idleMs`) or simply waiting in a lane (`waitingLane !== null`), let it finish; if it is spinning on repeated errors or stalled with high `idleMs`, intervene with `await swarm.send(runId, "Wrap up and summarize now.", { mode: "steer" })` or `await swarm.cancel(runId)`.
- **Keep batched parallel tool calls & wrap-up habits**: The default tool system prompt already instructs `readonly`/`workspace` workers to batch independent `read`/`grep`/`glob` calls (and edits to distinct files) in parallel. If you pass a custom `system` prompt that overrides the default, retain that guidance.
- **Continue instead of restarting after a timeout or manual stop**: Persisted runs keep both their workspace edits and full conversation history. Before calling `dispose`, inspect `swarm.result(runId)` or workspace `git diff`, and use `await swarm.send(runId, "Summarize completed changes and finish the remaining items.")` to finish the last mile without re-burning tokens from scratch.

## Rules & Constraints

- **Always dispose finished batches/runs**: Call `await swarm.dispose(id)` once you have extracted results so live in-memory agent scopes are released immediately instead of waiting for the 10-minute idle TTL (persisted runs remain reviewable in the BSH Swarm Observatory even after disposal).
- **No interactive approvals**: Swarm workers pin `approval/policy = "never"` and `sandbox/mode` (`read-only` or `workspace-write`). Operations requiring interactive approval fail closed deterministically.
- **Built-in resource lanes**: Tool calls from swarm workers are automatically throttled across lanes (`llm: 16`, `io-light: 8`, `search: 2`, `exec-heavy: 1`) without affecting human desktop sessions; cancelled runs evict queued tool calls immediately.
- **REPL sandbox**: Inside `js`, only `swarm` is available (no filesystem, shell, `fetch`, or imports). Wrap ad-hoc snippets in `{ ... }` blocks or assign to `globalThis.<name>` to avoid `SyntaxError: redeclaration`.
