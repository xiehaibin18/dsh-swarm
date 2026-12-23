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

The `dsh_swarm` MCP server connects to the local `dsh-swarm-plugin` inside the running DSH/BSH Host over a `0600` Unix Domain Socket (`~/.dsh/swarm.sock`, or `DSH_SWARM_SOCKET`). It exposes two tools:

- **`js`**: Persistent QuickJS WebAssembly REPL injecting a frozen `swarm` global object (45 s per-call limit; bindings persist across calls on the same connection).
- **`wait_for_event`**: Standalone renewable long-polling observer outside the `js` queue (default 50 s, up to 30 min). Supports `mode: "any"` (pipelined wakeup as each run finishes) or `mode: "all"` (wake when every target run is terminal).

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
         maxSteps: 24, // optional; defaults by profile: none=12, readonly=24, workspace=40 (max 200)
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
   - **`profile: "none"`** (default, default `maxSteps: 12`): zero tools, minimal prompt (~350 input tokens), fastest and cheapest for pure reasoning, classification, or JSON extraction.
   - **`profile: "readonly"`** (default `maxSteps: 24`): mounts the lean `swarm-native` preset (zero PTC subprocesses) and restricts to `read`, `read_image`, `grep`, `glob`.
   - **`profile: "workspace"`** (default `maxSteps: 40`, ceiling `200`): adds `edit`, `write`, `apply_patch`, `bash` (sandboxed `workspace-write`, non-persistent). Always pass `cwd`.
   - Use `allowTools: [...]` to fine-tune the whitelist. Runs are **persisted by default** (`ephemeral: false`) with `origin: "side"` (hidden from the desktop sidebar session list/search, yet clickable anytime from the Swarm Observatory to inspect the full workflow). Pass `ephemeral: true` for zero-disk throwaway pure-memory runs, or `visible: true` to also show a persisted run in the desktop sidebar.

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

## Rules & Constraints

- **Always dispose finished batches/runs**: Call `await swarm.dispose(id)` once you have extracted results so live in-memory agent scopes are released immediately instead of waiting for the 10-minute idle TTL (persisted runs remain reviewable in the BSH Swarm Observatory even after disposal).
- **No interactive approvals**: Swarm workers pin `approval/policy = "never"` and `sandbox/mode` (`read-only` or `workspace-write`). Operations requiring interactive approval fail closed deterministically.
- **Built-in resource lanes**: Tool calls from swarm workers are automatically throttled across lanes (`llm: 16`, `io-light: 8`, `search: 2`, `exec-heavy: 1`) without affecting human desktop sessions; cancelled runs evict queued tool calls immediately.
- **REPL sandbox**: Inside `js`, only `swarm` is available (no filesystem, shell, `fetch`, or imports). Wrap ad-hoc snippets in `{ ... }` blocks or assign to `globalThis.<name>` to avoid `SyntaxError: redeclaration`.
