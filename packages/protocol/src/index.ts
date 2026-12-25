import { z } from "zod";

export const DEFAULT_SOCKET_RELATIVE_PATH = ".dsh/swarm.sock";

export const TOOL_PROFILES = ["none", "readonly", "workspace"] as const;
export type ToolProfile = (typeof TOOL_PROFILES)[number];

export const RUNTIME_KINDS = ["none", "direct", "bun", "psychoscript", "jillclimb"] as const;
export type RuntimeKind = (typeof RUNTIME_KINDS)[number];

export const PTC_RUNTIMES = ["bun", "psychoscript", "jillclimb"] as const;
export type PtcRuntimeKind = (typeof PTC_RUNTIMES)[number];

export const RESERVED_PTC_ENTRY_TOOL = "run_code";

export function is_ptc_runtime(runtime: RuntimeKind): runtime is PtcRuntimeKind {
  return runtime === "bun" || runtime === "psychoscript" || runtime === "jillclimb";
}

export const LANE_NAMES = ["llm", "io-light", "search", "exec-heavy"] as const;
export type LaneName = (typeof LANE_NAMES)[number];

export const RUN_STATUSES = ["queued", "running", "completed", "failed", "cancelled"] as const;
export type RunStatus = (typeof RUN_STATUSES)[number];

export const EVENT_KINDS = [
  "run_started",
  "tool_started",
  "tool_finished",
  "turn_completed",
  "run_failed",
  "run_cancelled",
] as const;
export type SwarmEventKind = (typeof EVENT_KINDS)[number];

export const WAKE_ON_KINDS = ["tool_started", "tool_finished"] as const;
export type WakeOnKind = (typeof WAKE_ON_KINDS)[number];

export const json_schema_object = z.record(z.string(), z.unknown());
export type JsonSchemaObject = z.infer<typeof json_schema_object>;

export const create_run_input = z.object({
  provider: z.string().min(1).optional(),
  model: z.string().min(1).optional(),
  reasoningEffort: z.string().min(1).optional(),
  maxTokens: z.number().int().positive().optional(),
  prompt: z.string().min(1),
  system: z.string().optional(),
  label: z.string().min(1).max(120).optional(),
  profile: z.enum(TOOL_PROFILES).default("none"),
  runtime: z.enum(RUNTIME_KINDS).optional(),
  allowTools: z.array(z.string().min(1)).optional(),
  schema: json_schema_object.optional(),
  cwd: z.string().min(1).optional(),
  maxSteps: z.number().int().min(1).optional(),
  timeoutMs: z.number().int().min(1_000).optional(),
  ephemeral: z.boolean().default(false),
  visible: z.boolean().default(false),
}).superRefine((value, ctx) => {
  if (value.allowTools?.includes(RESERVED_PTC_ENTRY_TOOL)) {
    ctx.addIssue({
      code: "custom",
      path: ["allowTools"],
      message: `allowTools cannot include reserved PTC entry "${RESERVED_PTC_ENTRY_TOOL}"; specify underlying tools (e.g. "read", "grep", "edit") instead.`,
    });
  }
  const hasExplicitTools = (value.allowTools?.length ?? 0) > 0;
  if (value.runtime === "none" && (value.profile !== "none" || hasExplicitTools)) {
    ctx.addIssue({
      code: "custom",
      path: ["runtime"],
      message: 'runtime "none" cannot be combined with tools; omit profile/allowTools or choose another runtime.',
    });
  }
  if (value.runtime === "direct" && value.profile === "none" && !hasExplicitTools) {
    ctx.addIssue({
      code: "custom",
      path: ["runtime"],
      message: 'runtime "direct" requires at least one tool; set profile ("readonly" or "workspace") or non-empty allowTools.',
    });
  }
});
export type CreateRunInput = z.input<typeof create_run_input>;
export type ParsedCreateRunInput = z.output<typeof create_run_input>;

export const create_batch_input = z.object({
  tasks: z.array(create_run_input).min(1).max(100),
  concurrency: z.number().int().min(1).max(32).default(8),
  label: z.string().min(1).max(120).optional(),
});
export type CreateBatchInput = z.input<typeof create_batch_input>;
export type ParsedCreateBatchInput = z.output<typeof create_batch_input>;

export const send_run_input = z.object({
  prompt: z.string().min(1),
  mode: z.enum(["followup", "steer"]).default("followup"),
});
export type SendRunInput = z.input<typeof send_run_input>;

export const cancel_input = z.object({
  runId: z.string().min(1).optional(),
  batchId: z.string().min(1).optional(),
  reason: z.string().min(1).max(500).optional(),
}).refine((v) => Boolean(v.runId || v.batchId), {
  message: "Either runId or batchId is required.",
});
export type CancelInput = z.input<typeof cancel_input>;

export const dispose_input = z.object({
  runId: z.string().min(1).optional(),
  batchId: z.string().min(1).optional(),
}).refine((v) => Boolean(v.runId || v.batchId), {
  message: "Either runId or batchId is required.",
});
export type DisposeInput = z.input<typeof dispose_input>;

export const wait_input = z.object({
  ids: z.array(z.string().min(1)).min(1).max(100).optional(),
  batchId: z.string().min(1).optional(),
  mode: z.enum(["any", "all"]).default("any"),
  after: z.number().int().min(0).optional(),
  wakeOn: z.array(z.enum(WAKE_ON_KINDS)).optional(),
  timeoutMs: z.number().int().min(0).max(1_800_000).default(50_000),
}).refine((v) => Boolean(v.batchId || (v.ids && v.ids.length > 0)), {
  message: "Either batchId or ids is required.",
});
export type WaitInput = z.input<typeof wait_input>;
export type ParsedWaitInput = z.output<typeof wait_input>;

export const token_usage_schema = z.object({
  inputTokens: z.number().nonnegative().optional(),
  outputTokens: z.number().nonnegative().optional(),
  totalTokens: z.number().nonnegative().optional(),
  cacheReadTokens: z.number().nonnegative().optional(),
  cacheWriteTokens: z.number().nonnegative().optional(),
});
export type TokenUsageSummary = z.infer<typeof token_usage_schema>;

export const swarm_event_schema = z.object({
  seq: z.number().int().min(1),
  runId: z.string().min(1),
  batchId: z.string().min(1).nullable(),
  kind: z.enum(EVENT_KINDS),
  time: z.number().int(),
  toolName: z.string().optional(),
  lane: z.enum(LANE_NAMES).optional(),
  queuedMs: z.number().nonnegative().optional(),
  durationMs: z.number().nonnegative().optional(),
  isError: z.boolean().optional(),
  text: z.string().optional(),
  structured: z.unknown().optional(),
  steps: z.number().int().nonnegative().optional(),
  usage: token_usage_schema.optional(),
  error: z.string().optional(),
  reason: z.string().optional(),
});
export type SwarmEvent = z.infer<typeof swarm_event_schema>;

export const run_snapshot_schema = z.object({
  runId: z.string().min(1),
  batchId: z.string().min(1).nullable(),
  sessionId: z.string().min(1),
  label: z.string().nullable(),
  provider: z.string(),
  model: z.string(),
  profile: z.enum(TOOL_PROFILES),
  runtime: z.enum(RUNTIME_KINDS),
  presetId: z.string().nullable(),
  ephemeral: z.boolean(),
  status: z.enum(RUN_STATUSES),
  steps: z.number().int().nonnegative(),
  maxSteps: z.number().int().min(1).nullable(),
  timeoutMs: z.number().int().min(1_000).nullable(),
  toolCalls: z.number().int().nonnegative(),
  toolErrors: z.number().int().nonnegative(),
  lastTool: z.string().nullable(),
  lastToolLane: z.enum(LANE_NAMES).nullable(),
  waitingLane: z.enum(LANE_NAMES).nullable(),
  waitingMs: z.number().int().nonnegative().nullable(),
  createdAt: z.number().int(),
  startedAt: z.number().int().nullable(),
  lastActivityAt: z.number().int().nullable(),
  finishedAt: z.number().int().nullable(),
  elapsedMs: z.number().int().nonnegative().nullable(),
  idleMs: z.number().int().nonnegative().nullable(),
  text: z.string().nullable(),
  structured: z.unknown().optional(),
  usage: token_usage_schema.optional(),
  error: z.string().nullable(),
  disposed: z.boolean(),
});
export type RunSnapshot = z.infer<typeof run_snapshot_schema>;

export const batch_snapshot_schema = z.object({
  batchId: z.string().min(1),
  label: z.string().nullable(),
  concurrency: z.number().int().min(1),
  total: z.number().int().nonnegative(),
  queued: z.number().int().nonnegative(),
  running: z.number().int().nonnegative(),
  completed: z.number().int().nonnegative(),
  failed: z.number().int().nonnegative(),
  cancelled: z.number().int().nonnegative(),
  done: z.boolean(),
  runIds: z.array(z.string()),
  runs: z.array(run_snapshot_schema),
});
export type BatchSnapshot = z.infer<typeof batch_snapshot_schema>;

export const lane_stats_schema = z.object({
  limit: z.number().int().min(1),
  active: z.number().int().nonnegative(),
  queued: z.number().int().nonnegative(),
});
export type LaneStats = z.infer<typeof lane_stats_schema>;

export const runtime_status_schema = z.object({
  available: z.boolean(),
  presetId: z.string().nullable(),
  candidates: z.array(z.string()),
  reason: z.string().nullable(),
});
export type RuntimeStatus = z.infer<typeof runtime_status_schema>;

export const health_response_schema = z.object({
  ok: z.literal(true),
  pid: z.number().int(),
  rssBytes: z.number().int().nonnegative(),
  socketPath: z.string(),
  activeRuns: z.number().int().nonnegative(),
  trackedRuns: z.number().int().nonnegative(),
  trackedBatches: z.number().int().nonnegative(),
  lanes: z.record(z.enum(LANE_NAMES), lane_stats_schema),
  runtimes: z.record(z.enum(RUNTIME_KINDS), runtime_status_schema),
});
export type HealthResponse = z.infer<typeof health_response_schema>;

export const wait_response_schema = z.object({
  wokeReason: z.enum(["event", "terminal", "all_terminal", "timeout"]),
  cursor: z.number().int().min(0),
  events: z.array(swarm_event_schema),
  runs: z.array(run_snapshot_schema),
  allDone: z.boolean(),
  nextCall: z.object({
    tool: z.string().min(1),
    arguments: z.object({
      ids: z.array(z.string()).optional(),
      batchId: z.string().optional(),
      mode: z.enum(["any", "all"]),
      after: z.number().int().min(0),
      wakeOn: z.array(z.enum(WAKE_ON_KINDS)).optional(),
      timeoutMs: z.number().int().min(0).max(1_800_000),
    }),
  }).nullable(),
});
export type WaitResponse = z.infer<typeof wait_response_schema>;

export const repl_methods = [
  "help",
  "health",
  "models",
  "spawn",
  "run",
  "batch",
  "wait",
  "result",
  "results",
  "send",
  "cancel",
  "dispose",
] as const;
export type ReplMethod = (typeof repl_methods)[number];

export const repl_method_name = z.enum(repl_methods);
export const repl_help_topic = z.enum([...repl_methods, "guide", "all"]);
export type ReplHelpTopic = z.infer<typeof repl_help_topic>;

export const repl_args = {
  help: z.tuple([]).or(z.tuple([repl_help_topic])),
  health: z.tuple([]),
  models: z.tuple([]),
  spawn: z.tuple([create_run_input]),
  run: z.tuple([create_run_input]),
  batch: z.tuple([
    z.array(create_run_input).min(1).max(100),
  ]).or(z.tuple([
    z.array(create_run_input).min(1).max(100),
    z.object({
      concurrency: z.number().int().min(1).max(32).optional(),
      label: z.string().min(1).max(120).optional(),
    }),
  ])),
  wait: z.tuple([wait_input]),
  result: z.tuple([z.string().min(1)]),
  results: z.tuple([z.string().min(1)]),
  send: z.tuple([z.string().min(1), z.string().min(1)]).or(
    z.tuple([z.string().min(1), z.string().min(1), z.object({ mode: z.enum(["followup", "steer"]).optional() })]),
  ),
  cancel: z.tuple([z.string().min(1)]).or(z.tuple([z.string().min(1), z.string().min(1)])),
  dispose: z.tuple([z.string().min(1)]),
} as const;

export const repl_help: Record<ReplMethod, string> = {
  help: "help(topic?) — List methods + core guide, show one method (`help('batch')`), or re-display the complete guide (`help('guide')`).",
  health: "health() — Return BSH host PID, memory RSS, active run counts, resource lane occupancy, and available execution runtimes.",
  models: "models() — List available provider routes and models configured in BSH.",
  spawn: "spawn({ prompt, provider?, model?, reasoningEffort?, profile?, runtime?, allowTools?, schema?, cwd?, maxSteps?, timeoutMs?, ephemeral?, visible? }) — Start one background swarm run and return its RunSnapshot.",
  run: "run({ prompt, ... }) — Start one run and wait synchronously inside js (up to 35 s) for its final RunSnapshot; use spawn + wait_for_event for longer tasks.",
  batch: "batch(tasks, { concurrency?, label? }?) — Launch a bounded-concurrency batch of swarm runs and return BatchSnapshot with batchId and runIds.",
  wait: "wait({ batchId? | ids?, mode?: 'any'|'all', after?, wakeOn?, timeoutMs? }) — Short wait inside js (prefer standalone wait_for_event for long waits).",
  result: "result(runId) — Fetch the current RunSnapshot (status, steps, toolCalls, toolErrors, lastTool, waitingLane, waitingMs, elapsedMs, idleMs, text, structured, usage, error) for one run.",
  results: "results(batchId) — Fetch the current BatchSnapshot and all RunSnapshots (with live steps, tool counts, queue state, elapsedMs, and idleMs) for a batch.",
  send: "send(runId, prompt, { mode?: 'followup'|'steer' }?) — Send an additional turn or steer message to an active, non-disposed run.",
  cancel: "cancel(id, reason?) — Cancel a runId or batchId (evicts queued tool calls immediately).",
  dispose: "dispose(id) — Dispose a runId or batchId and release its in-memory agent scope.",
};

export function error_message(error: unknown): string {
  if (error instanceof Error) return error.message;
  return String(error);
}

export * from "./guidance.ts";
