import { repl_help, repl_methods, type ReplMethod } from "./index.ts";

export interface SwarmToolNames {
  readonly js: string;
  readonly wait: string;
}

export const MCP_SWARM_TOOL_NAMES: SwarmToolNames = {
  js: "js",
  wait: "wait_for_event",
};

export const NATIVE_SWARM_TOOL_NAMES: SwarmToolNames = {
  js: "swarm_js",
  wait: "swarm_wait",
};

export type DisclosureTopic = "core" | "tool_workers" | "structured_output";

export function build_js_tool_description(names: SwarmToolNames = MCP_SWARM_TOOL_NAMES): string {
  return [
    "Persistent JavaScript REPL for local DSH/BSH multi-model swarm orchestration (parallel batches, sharded audits, structured JSON extraction, cross-model verification, and scoped workspace edits).",
    `On your first call (or after a reset or context compaction), start with a discovery call such as \`await swarm.health()\` or \`await swarm.models()\` (or \`await swarm.help()\`). The first tool response automatically includes the full swarm usage guide; read it before spawning workers. Call \`await swarm.help("guide")\` anytime to re-display the full guide.`,
    `Each call returns the last expression. Bindings persist until the session ends or a 45 s evaluationTimeout resets them. For long runs or batches, call \`swarm.spawn\` / \`swarm.batch\` and wait outside \`${names.js}\` using \`${names.wait}\`.`,
    "Only the frozen `swarm` global is available (no filesystem, shell, fetch, or imports). Wrap ad-hoc `const`/`let` snippets in `{ ... }` or assign to `globalThis.<name>`.",
  ].join("\n\n");
}

export function build_wait_tool_description(names: SwarmToolNames = MCP_SWARM_TOOL_NAMES): string {
  return (
    `Wait outside \`${names.js}\` for one or more swarm runIds or a batchId. ` +
    "Supports mode='any' (wake as each run completes for pipelined aggregation) or mode='all' (wake when every target run is terminal). " +
    "Optionally set wakeOn to ['tool_started', 'tool_finished']. " +
    "Follow nextCall.arguments to continue waiting. Default 50 s, maximum 30 min."
  );
}

export function render_core_guide(names: SwarmToolNames = MCP_SWARM_TOOL_NAMES): string {
  const methodList = repl_methods.map((m) => `- \`swarm.${repl_help[m]}\``).join("\n");
  return [
    "## DSH Swarm Guide (disclosed once per REPL session)",
    "",
    "### Workflow",
    "1. Discover available providers/models and host load: `await swarm.models()`, `await swarm.health()`.",
    "2. Launch work: `await swarm.batch(tasks, { concurrency: 8, label })`, `await swarm.spawn(task)`, or short sync `await swarm.run(task)` (<= 35 s).",
    `3. Wait outside \`${names.js}\`: call \`${names.wait}\` with \`{ batchId, mode: "all", timeoutMs: 50000 }\` (or \`mode: "any"\` + \`after\` for pipelined streaming). Follow \`nextCall.arguments\` on partial wakeups or timeouts.`,
    "4. Inspect, steer, or cancel: `await swarm.results(batchId)`, `await swarm.result(runId)`, `await swarm.send(runId, msg, { mode: 'followup' | 'steer' })`, `await swarm.cancel(id)`.",
    "5. Always clean up live handles when done: `await swarm.dispose(id)` (persisted runs remain viewable in BSH Swarm Observatory).",
    "",
    "### Profiles, Runtimes, Persistence & Cutoffs",
    '- `profile`: `"none"` (default — zero tools, ~350-token prompt, fastest for pure reasoning/classification/JSON) | `"readonly"` (`read`/`read_image`/`grep`/`glob`) | `"workspace"` (+`edit`/`write`/`apply_patch`/`bash` sandboxed `workspace-write`; pass `cwd`). Use `allowTools` to narrow further (name inner tools, never `"run_code"`).',
    '- `runtime` (optional, orthogonal to `profile`/`model`; omit to keep default `"none"` without tools or `"direct"` with tools; check `health.runtimes` first — unavailable runtimes fail with `503` without downgrading):',
    '  - `"none"`: zero tools, lowest latency/cost — best for pure reasoning, classification, scoring, or text-only JSON extraction.',
    '  - `"direct"` (default for tool workers): direct native tool calls, zero PTC subprocesses, fewest round-trips — best for single-file/targeted reads, routine Explorer/Verifier lookups, and workspace edits.',
    '  - `"jillclimb"` (external Rust PTC — restricted TypeScript `run_code` + `tools.*` only; NO Node/Bun APIs, fs, or imports; bounded fuel/memory): ~15 MiB/worker and ~30% lower uncached input tokens via in-script filtering — best for multi-file deep reviews, high-concurrency sharded reviews, and large JSON/log aggregation.',
    '  - `"bun"` (host native Bun PTC — `run_code` + `tools.*`, ~50 MiB/worker): heavier RAM than `"jillclimb"`; reserve for tasks genuinely needing host-permitted JS/TS runtime/module capabilities.',
    '  - `"psychoscript"` (external Bun-subprocess TS interpreter — `tools.*` only; NO Node/Bun APIs, fs, or imports): fast warm calls/async aggregation, but highest RAM (~90 MiB/worker) — avoid for high-concurrency short reviews; consider only for low-concurrency, long-lived multi-turn orchestration.',
    '- Persistence: runs are persisted by default (`ephemeral: false`, `origin: "side"`, hidden from desktop sidebar list/search yet inspectable anytime in Swarm Observatory). Pass `ephemeral: true` for zero-disk throwaway runs or `visible: true` to show in sidebar.',
    "- Uncapped defaults: `maxSteps` and `timeoutMs` are omitted/uncapped by default and lane queues do not time out automatically. Every snapshot reports live `steps`, `elapsedMs`, `idleMs`, `toolCalls`, `toolErrors`, `lastTool`, `waitingLane`, `waitingMs`, and `usage` so you decide when to `steer` or `cancel`. Set `maxSteps`/`timeoutMs` only when you explicitly want a hard cutoff.",
    "- Built-in lanes & sandbox: tool calls are throttled across `llm: 16`, `io-light: 8`, `search: 2`, `exec-heavy: 1`; workers pin `approval/policy = 'never'`. Inside this REPL, wrap `const`/`let` in `{ ... }` or assign to `globalThis.<name>` to avoid redeclaration errors.",
    "",
    "### Methods (`await swarm.help('<method>')` for details; `await swarm.help('guide')` to re-read)",
    methodList,
  ].join("\n");
}

export function render_tool_workers_tip(): string {
  return [
    "### Worker Best Practices (readonly / workspace)",
    '- Match `reasoningEffort` to difficulty: omit it or use `"medium"` for routine audits/edits/docs; reserve `"high"` for hard debugging or deep design reviews.',
    '- Keep default `"direct"` for lightweight targeted reads/edits; switch explicitly to `"jillclimb"` (when available in `health.runtimes`) when workers must filter across many files or large JSON/logs.',
    "- Scope each `workspace` worker tightly (1-5 files with disjoint paths when running in parallel). Split large multi-stage work into a `readonly` pass followed by focused `workspace` workers.",
    "- Monitor live health on wakeups: if `toolErrors === 0` with low `idleMs` or `waitingLane !== null`, let it finish; if spinning on errors or stalled with high `idleMs`, intervene with `swarm.send(runId, ..., { mode: 'steer' })` or `swarm.cancel(runId)`.",
    "- Continue instead of restarting: persisted runs keep workspace edits and history—use `swarm.send(runId, ...)` before `dispose` to finish remaining work.",
    "- The default tool system prompt already instructs workers to batch independent `read`/`grep`/`glob` calls in parallel; retain that guidance if you override `system`.",
  ].join("\n");
}

export function render_structured_output_tip(): string {
  return [
    "### Structured Output Tip",
    "- Workers with `schema` report their final answer via a scoped `structured_output` tool; read the validated payload from `run.structured` on `result()` / `results()` / wait snapshots.",
  ].join("\n");
}

export function render_full_guide(names: SwarmToolNames = MCP_SWARM_TOOL_NAMES): string {
  return [
    render_core_guide(names),
    "",
    render_tool_workers_tip(),
    "",
    render_structured_output_tip(),
  ].join("\n");
}

function task_uses_tool_worker(task: { profile?: string; runtime?: string; allowTools?: readonly string[] } | undefined): boolean {
  if (!task) return false;
  if (task.profile === "readonly" || task.profile === "workspace") return true;
  if ((task.allowTools?.length ?? 0) > 0) return true;
  return task.runtime !== undefined && task.runtime !== "none";
}

function args_include_tool_worker(method: ReplMethod, args: unknown[]): boolean {
  if (method === "spawn" || method === "run") {
    return task_uses_tool_worker(args[0] as { profile?: string; runtime?: string; allowTools?: readonly string[] } | undefined);
  }
  if (method === "batch") {
    const tasks = args[0];
    return (
      Array.isArray(tasks) &&
      tasks.some((t) =>
        task_uses_tool_worker(t as { profile?: string; runtime?: string; allowTools?: readonly string[] } | undefined),
      )
    );
  }
  return false;
}

function args_include_schema(method: ReplMethod, args: unknown[]): boolean {
  if (method === "spawn" || method === "run") {
    const task = args[0] as { schema?: unknown } | undefined;
    return task?.schema !== undefined;
  }
  if (method === "batch") {
    const tasks = args[0];
    return Array.isArray(tasks) && tasks.some((t) => (t as { schema?: unknown } | undefined)?.schema !== undefined);
  }
  return false;
}

export class ProgressiveDisclosureTracker {
  private readonly disclosed = new Set<DisclosureTopic>();
  private pendingNotes: string[] = [];

  constructor(private readonly names: SwarmToolNames = MCP_SWARM_TOOL_NAMES) {}

  reset(): void {
    this.disclosed.clear();
    this.pendingNotes = [];
  }

  has_disclosed(topic: DisclosureTopic): boolean {
    return this.disclosed.has(topic);
  }

  mark_disclosed(topic: DisclosureTopic): void {
    this.disclosed.add(topic);
  }

  record_call(method: ReplMethod, args: unknown[]): void {
    // Explicit help() / help("guide") returns guide text directly in the JS value,
    // so mark core (and full guide topics) disclosed without duplicating into side notes.
    if (method === "help") {
      const topic = args[0];
      if (topic === "guide" || topic === "all") {
        this.disclosed.add("core");
        this.disclosed.add("tool_workers");
        this.disclosed.add("structured_output");
        return;
      }
      if (topic === undefined) {
        this.disclosed.add("core");
        return;
      }
    }

    if (!this.disclosed.has("core")) {
      this.disclosed.add("core");
      this.pendingNotes.push(render_core_guide(this.names));
    }

    if (!this.disclosed.has("tool_workers") && args_include_tool_worker(method, args)) {
      this.disclosed.add("tool_workers");
      this.pendingNotes.push(render_tool_workers_tip());
    }

    if (!this.disclosed.has("structured_output") && args_include_schema(method, args)) {
      this.disclosed.add("structured_output");
      this.pendingNotes.push(render_structured_output_tip());
    }
  }

  drain_notes(): string[] {
    if (this.pendingNotes.length === 0) return [];
    const out = this.pendingNotes;
    this.pendingNotes = [];
    return out;
  }
}
