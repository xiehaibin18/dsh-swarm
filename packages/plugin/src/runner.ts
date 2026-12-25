import { randomUUID } from "node:crypto";
import {
  error_message,
  type BatchSnapshot,
  type HealthResponse,
  type LaneName,
  type LaneStats,
  type ParsedCreateBatchInput,
  type ParsedCreateRunInput,
  type ParsedWaitInput,
  type RunSnapshot,
  type RunStatus,
  type SwarmEvent,
  type SwarmEventKind,
  type TokenUsageSummary,
  type ToolProfile,
  type WaitResponse,
  type WakeOnKind,
} from "@herbin/dsh-swarm-protocol";
import type {
  HostAgent,
  HostAgentContext,
  HostAgentHandle,
  HostAgentPresetsService,
  HostContentBlock,
  HostContext,
  HostDefaultModelService,
  HostSessionEvent,
  HostToolDispatchExecution,
  HostToolExecutionResult,
  HostUserMessage,
} from "./host-types.ts";
import { classify_tool_lane, type LaneLimits, LaneScheduler } from "./lanes.ts";
import { MemorySessionData } from "./memory-session-data.ts";
import {
  attach_structured_output,
  STRUCTURED_OUTPUT_INSTRUCTION,
  STRUCTURED_OUTPUT_TOOL,
  type StructuredOutputHandle,
} from "./structured-output.ts";

export class SwarmHttpError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
  ) {
    super(message);
    this.name = "SwarmHttpError";
  }
}

const PROFILE_ALLOWED_TOOLS: Record<ToolProfile, readonly string[]> = {
  none: [],
  readonly: ["read", "read_image", "grep", "glob"],
  workspace: ["read", "read_image", "grep", "glob", "edit", "write", "apply_patch", "str_replace_editor", "bash"],
};

const SWARM_NATIVE_PRESET_ID = "swarm-native";
const DSP_MUTE_SESSION_EVENT = "dsp/mute-session";
const SWARM_META_EVENT = "plugin:dsh-swarm/meta";
const DEFAULT_PURE_SYSTEM_PROMPT = "You are a concise, accurate assistant. Follow the user's instructions directly.";
const DEFAULT_TOOL_SYSTEM_PROMPT =
  "You are a focused worker agent. Batch independent tool calls (such as multiple read, grep, or glob calls, or edits to distinct files) in parallel within the same turn to minimize round-trips. Avoid redundant re-reads, and report concise, evidence-based results.";
const DEFAULT_EPHEMERAL_TTL_MS = 10 * 60_000;
const MAX_RETAINED_DISPOSED_RUNS = 100;
const MAX_TOOL_OUTPUT_CHARS = 64_000;
const TERMINAL_STATUSES = new Set<RunStatus>(["completed", "failed", "cancelled"]);

function is_terminal(status: RunStatus): boolean {
  return TERMINAL_STATUSES.has(status);
}

function extract_text_from_blocks(blocks: readonly HostContentBlock[] | undefined): string {
  if (!Array.isArray(blocks)) return "";
  const parts: string[] = [];
  for (const block of blocks) {
    if (block && block.type === "text" && typeof block.text === "string") {
      parts.push(block.text);
    }
  }
  return parts.join("");
}

function extract_stream_text(stream: unknown): string {
  if (!Array.isArray(stream)) return "";
  const parts: string[] = [];
  for (const item of stream) {
    if (!item || typeof item !== "object") continue;
    const chunk = (item as Record<string, unknown>).chunk ?? item;
    if (!chunk || typeof chunk !== "object") continue;
    const rec = chunk as Record<string, unknown>;
    if ((rec.type === "text-delta" || rec.type === "text") && typeof rec.text === "string") {
      parts.push(rec.text);
    } else if (rec.type === "text-delta" && typeof rec.delta === "string") {
      parts.push(rec.delta);
    }
  }
  return parts.join("");
}

function extract_usage(eventData: Record<string, unknown>): TokenUsageSummary | undefined {
  const raw = eventData.usage as Record<string, unknown> | undefined;
  if (!raw || typeof raw !== "object") return undefined;
  const inputTokens = typeof raw.inputTokens === "number" ? raw.inputTokens : (typeof raw.input === "number" ? raw.input : undefined);
  const outputTokens = typeof raw.outputTokens === "number" ? raw.outputTokens : (typeof raw.output === "number" ? raw.output : undefined);
  const totalTokens = typeof raw.totalTokens === "number" ? raw.totalTokens : (typeof raw.total === "number" ? raw.total : undefined);
  const cacheReadTokens = typeof raw.cacheReadTokens === "number" ? raw.cacheReadTokens : (typeof raw.cacheRead === "number" ? raw.cacheRead : undefined);
  const cacheWriteTokens = typeof raw.cacheWriteTokens === "number" ? raw.cacheWriteTokens : (typeof raw.cacheWrite === "number" ? raw.cacheWrite : undefined);
  if (
    inputTokens === undefined &&
    outputTokens === undefined &&
    totalTokens === undefined &&
    cacheReadTokens === undefined &&
    cacheWriteTokens === undefined
  ) {
    return undefined;
  }
  return {
    ...(inputTokens !== undefined ? { inputTokens } : {}),
    ...(outputTokens !== undefined ? { outputTokens } : {}),
    ...(totalTokens !== undefined ? { totalTokens } : {}),
    ...(cacheReadTokens !== undefined ? { cacheReadTokens } : {}),
    ...(cacheWriteTokens !== undefined ? { cacheWriteTokens } : {}),
  };
}

function merge_usage(prev: TokenUsageSummary | undefined, next: TokenUsageSummary | undefined): TokenUsageSummary | undefined {
  if (!next) return prev;
  if (!prev) return next;
  const sum = (a: number | undefined, b: number | undefined) =>
    a === undefined && b === undefined ? undefined : (a ?? 0) + (b ?? 0);
  return {
    ...(sum(prev.inputTokens, next.inputTokens) !== undefined ? { inputTokens: sum(prev.inputTokens, next.inputTokens) } : {}),
    ...(sum(prev.outputTokens, next.outputTokens) !== undefined ? { outputTokens: sum(prev.outputTokens, next.outputTokens) } : {}),
    ...(sum(prev.totalTokens, next.totalTokens) !== undefined ? { totalTokens: sum(prev.totalTokens, next.totalTokens) } : {}),
    ...(sum(prev.cacheReadTokens, next.cacheReadTokens) !== undefined ? { cacheReadTokens: sum(prev.cacheReadTokens, next.cacheReadTokens) } : {}),
    ...(sum(prev.cacheWriteTokens, next.cacheWriteTokens) !== undefined ? { cacheWriteTokens: sum(prev.cacheWriteTokens, next.cacheWriteTokens) } : {}),
  };
}

function create_swarm_user_message(prompt: string): HostUserMessage {
  return {
    id: `msg_${randomUUID()}`,
    role: "user",
    content: [{ type: "text", text: prompt }],
    source: { kind: "dsh-swarm" },
  };
}

/**
 * Mirrors BSH's AssistantOutputFold: prefers the last non-empty assistant/message
 * and falls back to streamed assistant text if no final message exists.
 */
class OutputAccumulator {
  private finalBlocks: readonly HostContentBlock[] | undefined;
  private streamedParts: string[] = [];

  push(event: HostSessionEvent): void {
    if (event.type === "assistant/message") {
      const msg = event.data.message as { readonly content?: readonly HostContentBlock[] } | undefined;
      const content = msg?.content;
      if (Array.isArray(content) && content.length > 0) {
        const text = extract_text_from_blocks(content);
        if (text.length > 0) {
          this.finalBlocks = content;
          this.streamedParts = [];
        }
      }
    }
    if (event.type === "assistant/message" || event.type === "assistant/attempt") {
      if (this.finalBlocks === undefined) {
        const text = extract_stream_text(event.data.stream);
        if (text.length > 0) this.streamedParts.push(text);
      }
    }
  }

  reset_for_turn(): void {
    this.finalBlocks = undefined;
    this.streamedParts = [];
  }

  collect(): string | null {
    if (this.finalBlocks !== undefined) return extract_text_from_blocks(this.finalBlocks);
    if (this.streamedParts.length > 0) return this.streamedParts.join("");
    return null;
  }
}

interface ManagedRun {
  readonly runId: string;
  readonly batchId: string | null;
  readonly sessionId: string;
  readonly input: ParsedCreateRunInput;
  readonly provider: string;
  readonly model: string;
  readonly createdAt: number;
  readonly controller: AbortController;
  readonly output: OutputAccumulator;
  status: RunStatus;
  steps: number;
  toolCalls: number;
  toolErrors: number;
  startedAt: number | null;
  lastActivityAt: number | null;
  finishedAt: number | null;
  text: string | null;
  structured: unknown;
  usage: TokenUsageSummary | undefined;
  error: string | null;
  disposed: boolean;
  cancelReason: string | undefined;
  handle: HostAgentHandle | undefined;
  structuredHandle: StructuredOutputHandle | undefined;
  timeoutTimer: ReturnType<typeof setTimeout> | undefined;
  ttlTimer: ReturnType<typeof setTimeout> | undefined;
  activeTurn: Promise<void> | undefined;
  disposal: Promise<void> | undefined;
  lastTool: string | null;
  lastToolLane: LaneName | null;
  readonly waitingLeases: Map<symbol, { readonly lane: LaneName; readonly since: number }>;
}

interface ManagedBatch {
  readonly batchId: string;
  readonly label: string | null;
  readonly concurrency: number;
  readonly runIds: string[];
  readonly pendingQueue: ManagedRun[];
  activeCount: number;
}

interface EventWaiter {
  readonly targetIds: ReadonlySet<string>;
  readonly batchId: string | undefined;
  readonly mode: "any" | "all";
  readonly after: number;
  readonly wakeOn: ReadonlySet<WakeOnKind>;
  readonly timeoutMs: number;
  readonly waitToolName: string;
  resolve: (response: WaitResponse) => void;
  cleanup: () => void;
}

export type ObservatoryRun = RunSnapshot;

export interface ObservatorySnapshot {
  readonly listening: boolean;
  readonly socketPath: string;
  readonly pid: number;
  readonly rssBytes: number;
  readonly activeRuns: number;
  readonly trackedRuns: number;
  readonly trackedBatches: number;
  readonly lanes: Record<LaneName, LaneStats>;
  readonly totals: {
    readonly inputTokens: number;
    readonly outputTokens: number;
    readonly totalTokens: number;
  };
  readonly batches: ReadonlyArray<{
    readonly batchId: string;
    readonly label: string | null;
    readonly concurrency: number;
    readonly total: number;
    readonly queued: number;
    readonly running: number;
    readonly completed: number;
    readonly failed: number;
    readonly cancelled: number;
    readonly done: boolean;
    readonly runs: ObservatoryRun[];
  }>;
  readonly standaloneRuns: ObservatoryRun[];
}

export interface SwarmManagerOptions {
  readonly socketPath: string;
  readonly laneLimits?: Partial<LaneLimits>;
  readonly ephemeralTtlMs?: number;
  readonly queueTimeoutMs?: number;
}

export class SwarmManager {
  readonly lanes: LaneScheduler;
  private readonly socketPath: string;
  private readonly ephemeralTtlMs: number;
  private readonly runs = new Map<string, ManagedRun>();
  private readonly batches = new Map<string, ManagedBatch>();
  private readonly events: SwarmEvent[] = [];
  private readonly waiters = new Set<EventWaiter>();
  private eventSeq = 0;
  private closed = false;
  private listening = false;

  constructor(
    private readonly ctx: HostContext,
    options: SwarmManagerOptions,
  ) {
    this.socketPath = options.socketPath;
    this.ephemeralTtlMs = options.ephemeralTtlMs ?? DEFAULT_EPHEMERAL_TTL_MS;
    this.lanes = new LaneScheduler(options.laneLimits, options.queueTimeoutMs);
  }

  set_listening(value: boolean): void {
    this.listening = value;
  }

  is_swarm_session(sessionId: string | undefined): boolean {
    if (!sessionId) return false;
    if (sessionId.startsWith("swarm-run_")) return true;
    for (const run of this.runs.values()) {
      if (run.sessionId === sessionId) return true;
    }
    return false;
  }

  update_lane_limits(partial: Partial<LaneLimits>): Record<LaneName, LaneStats> {
    return this.lanes.update_limits(partial);
  }

  get_health(): HealthResponse {
    let activeRuns = 0;
    for (const run of this.runs.values()) {
      if (run.status === "queued" || run.status === "running") activeRuns += 1;
    }
    return {
      ok: true,
      pid: process.pid,
      rssBytes: process.memoryUsage.rss(),
      socketPath: this.socketPath,
      activeRuns,
      trackedRuns: this.runs.size,
      trackedBatches: this.batches.size,
      lanes: this.lanes.stats(),
    };
  }

  async list_models(): Promise<{
    readonly providers: ReadonlyArray<{
      readonly id: string;
      readonly name: string;
      readonly models: readonly Record<string, unknown>[];
    }>;
  }> {
    const rawProviders = this.ctx.llm.listProviders();
    const order = this.ctx.llm.getProviderOrder?.() ?? [];
    const orderIndex = new Map(order.map((id, index) => [id, index]));
    const sorted = [...rawProviders].sort((a, b) => {
      const ia = orderIndex.get(a.id) ?? Number.MAX_SAFE_INTEGER;
      const ib = orderIndex.get(b.id) ?? Number.MAX_SAFE_INTEGER;
      return ia !== ib ? ia - ib : a.id.localeCompare(b.id);
    });

    const providers = await Promise.all(
      sorted.map(async (provider) => {
        let models: readonly Record<string, unknown>[] = [];
        try {
          models = await this.ctx.llm.listModels(provider.id);
        } catch {
          models = [];
        }
        return {
          id: provider.id,
          name: String(provider.displayName ?? provider.name ?? provider.id),
          models,
        };
      }),
    );
    return { providers };
  }

  private async resolve_route(
    requestedProvider: string | undefined,
    requestedModel: string | undefined,
  ): Promise<{ readonly provider: string; readonly model: string }> {
    if (requestedProvider && requestedModel) {
      return { provider: requestedProvider, model: requestedModel };
    }

    const defaultSvc = this.ctx.get<HostDefaultModelService>("agentDefaultModel");
    const defaultSel = defaultSvc?.current?.() ?? defaultSvc?.get?.() ?? defaultSvc;
    const provider = requestedProvider ?? defaultSel?.provider;
    let model = requestedModel ?? (provider === defaultSel?.provider ? defaultSel?.model : undefined);

    if (provider && model) {
      return { provider, model };
    }

    const providers = this.ctx.llm.listProviders();
    const chosenProvider = provider ?? providers[0]?.id;
    if (!chosenProvider) {
      throw new SwarmHttpError(400, "no_provider", "No LLM provider is configured in BSH.");
    }

    if (!model) {
      const models = await this.ctx.llm.listModels(chosenProvider);
      model = models[0]?.id;
    }
    if (!model) {
      throw new SwarmHttpError(400, "model_required", `No model could be resolved for provider "${chosenProvider}".`);
    }
    return { provider: chosenProvider, model };
  }

  async create_run(input: ParsedCreateRunInput, batchId: string | null = null): Promise<RunSnapshot> {
    if (this.closed) {
      throw new SwarmHttpError(503, "swarm_closed", "dsh-swarm plugin is shutting down.");
    }
    const route = await this.resolve_route(input.provider, input.model);
    const run = this.create_run_record(input, route.provider, route.model, batchId);
    this.runs.set(run.runId, run);
    if (batchId === null) {
      void this.launch_run(run);
    }
    return this.snapshot_run(run);
  }

  async create_batch(input: ParsedCreateBatchInput): Promise<BatchSnapshot> {
    if (this.closed) {
      throw new SwarmHttpError(503, "swarm_closed", "dsh-swarm plugin is shutting down.");
    }
    const batchId = `batch_${randomUUID()}`;
    const resolvedRoutes = await Promise.all(
      input.tasks.map((task) => this.resolve_route(task.provider, task.model)),
    );

    const batch: ManagedBatch = {
      batchId,
      label: input.label ?? null,
      concurrency: Math.min(input.concurrency, input.tasks.length),
      runIds: [],
      pendingQueue: [],
      activeCount: 0,
    };

    for (let i = 0; i < input.tasks.length; i += 1) {
      const task = input.tasks[i]!;
      const route = resolvedRoutes[i]!;
      const run = this.create_run_record(task, route.provider, route.model, batchId);
      this.runs.set(run.runId, run);
      batch.runIds.push(run.runId);
      batch.pendingQueue.push(run);
    }

    this.batches.set(batchId, batch);
    this.pump_batch(batch);
    return this.snapshot_batch(batch);
  }

  get_run_snapshot(runId: string): RunSnapshot {
    const run = this.runs.get(runId);
    if (!run) {
      throw new SwarmHttpError(404, "run_not_found", `Unknown runId: ${runId}`);
    }
    return this.snapshot_run(run);
  }

  get_batch_snapshot(batchId: string): BatchSnapshot {
    const batch = this.batches.get(batchId);
    if (!batch) {
      throw new SwarmHttpError(404, "batch_not_found", `Unknown batchId: ${batchId}`);
    }
    return this.snapshot_batch(batch);
  }

  async send_to_run(runId: string, prompt: string, mode: "followup" | "steer" = "followup"): Promise<RunSnapshot> {
    const run = this.runs.get(runId);
    if (!run) {
      throw new SwarmHttpError(404, "run_not_found", `Unknown runId: ${runId}`);
    }
    if (run.disposed || !run.handle) {
      throw new SwarmHttpError(409, "run_disposed", `Run "${runId}" has already been disposed or has not started.`);
    }
    if (run.status === "cancelled") {
      throw new SwarmHttpError(409, "run_cancelled", `Run "${runId}" was cancelled and cannot accept new messages.`);
    }

    this.clear_ttl_timer(run);
    const agent = run.handle.agent;
    const message = create_swarm_user_message(prompt);

    if (mode === "steer") {
      agent.steer(message);
      if (run.status !== "running") {
        this.start_followup_tracking(run);
      }
      return this.snapshot_run(run);
    }

    if (run.status === "running") {
      throw new SwarmHttpError(409, "run_busy", `Run "${runId}" is still running. Wait for completion or use mode="steer".`);
    }

    run.output.reset_for_turn();
    run.status = "running";
    run.error = null;
    run.finishedAt = null;
    this.arm_run_timeout(run);
    this.emit_event(run, "run_started");
    agent.followup(message);
    this.start_followup_tracking(run);
    return this.snapshot_run(run);
  }

  async cancel(target: { readonly runId?: string; readonly batchId?: string; readonly reason?: string }): Promise<{
    readonly cancelledRunIds: string[];
  }> {
    const reason = target.reason ?? "Cancelled by caller.";
    const targets = this.resolve_target_runs(target.runId, target.batchId);
    const cancelledRunIds: string[] = [];

    for (const run of targets) {
      if (is_terminal(run.status)) continue;
      cancelledRunIds.push(run.runId);
      this.cancel_single_run(run, reason);
    }

    return { cancelledRunIds };
  }

  async dispose(target: { readonly runId?: string; readonly batchId?: string }): Promise<{
    readonly disposedRunIds: string[];
  }> {
    const targets = this.resolve_target_runs(target.runId, target.batchId);
    const disposedRunIds: string[] = [];

    await Promise.allSettled(
      targets.map(async (run) => {
        disposedRunIds.push(run.runId);
        await this.dispose_single_run(run);
      }),
    );

    return { disposedRunIds };
  }

  async cancel_all(reason = "Cancelled all active runs by operator."): Promise<{
    readonly cancelledRunIds: string[];
  }> {
    const cancelledRunIds: string[] = [];
    for (const run of this.runs.values()) {
      if (is_terminal(run.status)) continue;
      cancelledRunIds.push(run.runId);
      this.cancel_single_run(run, reason);
    }
    return { cancelledRunIds };
  }

  async dispose_all(): Promise<{ readonly disposedRunIds: string[] }> {
    const disposedRunIds: string[] = [];
    await Promise.allSettled(
      [...this.runs.values()].map(async (run) => {
        disposedRunIds.push(run.runId);
        await this.dispose_single_run(run);
      }),
    );
    return { disposedRunIds };
  }

  clear_disposed_history(): { readonly clearedRunIds: string[]; readonly clearedBatchIds: string[] } {
    const clearedRunIds: string[] = [];
    for (const run of this.runs.values()) {
      if (run.disposed) clearedRunIds.push(run.runId);
    }
    const clearedBatchIds = this.remove_runs_from_history(clearedRunIds);
    return { clearedRunIds, clearedBatchIds };
  }

  private remove_runs_from_history(runIds: readonly string[]): string[] {
    if (runIds.length === 0) return [];
    const removed = new Set(runIds);
    for (const runId of removed) this.runs.delete(runId);

    const clearedBatchIds: string[] = [];
    for (const batch of [...this.batches.values()]) {
      const remaining = batch.runIds.filter((id) => !removed.has(id));
      if (remaining.length === batch.runIds.length) continue;
      batch.runIds.length = 0;
      batch.runIds.push(...remaining);
      if (batch.runIds.length === 0) {
        this.batches.delete(batch.batchId);
        clearedBatchIds.push(batch.batchId);
      }
    }
    return clearedBatchIds;
  }

  private prune_disposed_history(): void {
    const disposed = [...this.runs.values()]
      .map((run, index) => ({ run, index }))
      .filter((entry) => entry.run.disposed)
      .sort(
        (a, b) =>
          (a.run.finishedAt ?? a.run.createdAt) - (b.run.finishedAt ?? b.run.createdAt) ||
          a.index - b.index,
      );

    const overflow = disposed.length - MAX_RETAINED_DISPOSED_RUNS;
    if (overflow <= 0) return;

    this.remove_runs_from_history(disposed.slice(0, overflow).map((entry) => entry.run.runId));
  }

  get_observatory_snapshot(): ObservatorySnapshot {
    const allRuns = [...this.runs.values()];

    let activeRuns = 0;
    const totals = { inputTokens: 0, outputTokens: 0, totalTokens: 0 };
    for (const run of allRuns) {
      if (run.status === "queued" || run.status === "running") activeRuns += 1;
      if (run.usage) {
        totals.inputTokens += run.usage.inputTokens ?? 0;
        totals.outputTokens += run.usage.outputTokens ?? 0;
        totals.totalTokens += run.usage.totalTokens ?? 0;
      }
    }

    // Batches newest-first, using the newest run in each batch as its recency key.
    const orderedBatches = [...this.batches.values()]
      .map((batch, index) => ({ batch, index, recency: this.batch_recency(batch) }))
      .sort((a, b) => (b.recency - a.recency) || (b.index - a.index))
      .map((entry) => entry.batch);

    const batches = orderedBatches.map((batch) => {
      const runs = batch.runIds
        .map((id) => this.runs.get(id))
        .filter((run): run is ManagedRun => Boolean(run));

      let queued = 0;
      let running = 0;
      let completed = 0;
      let failed = 0;
      let cancelled = 0;
      for (const run of runs) {
        if (run.status === "queued") queued += 1;
        else if (run.status === "running") running += 1;
        else if (run.status === "completed") completed += 1;
        else if (run.status === "failed") failed += 1;
        else if (run.status === "cancelled") cancelled += 1;
      }

      return {
        batchId: batch.batchId,
        label: batch.label,
        concurrency: batch.concurrency,
        total: runs.length,
        queued,
        running,
        completed,
        failed,
        cancelled,
        done: queued === 0 && running === 0,
        runs: runs.map((run) => this.snapshot_observatory_run(run)),
      };
    });

    const standaloneRuns = allRuns
      .map((run, index) => ({ run, index }))
      .filter((entry) => entry.run.batchId === null)
      .sort((a, b) => (b.run.createdAt - a.run.createdAt) || (b.index - a.index))
      .map((entry) => this.snapshot_observatory_run(entry.run));

    return {
      listening: this.listening,
      socketPath: this.socketPath,
      pid: process.pid,
      rssBytes: process.memoryUsage.rss(),
      activeRuns,
      trackedRuns: this.runs.size,
      trackedBatches: this.batches.size,
      lanes: this.lanes.stats(),
      totals,
      batches,
      standaloneRuns,
    };
  }

  async wait(
    input: ParsedWaitInput,
    signal?: AbortSignal,
    waitToolName = "wait_for_event",
  ): Promise<WaitResponse> {
    const targetRuns = this.resolve_wait_targets(input.ids, input.batchId);
    const targetIds = new Set(targetRuns.map((run) => run.runId));
    const after = input.after ?? 0;
    const wakeOn = new Set<WakeOnKind>(input.wakeOn ?? []);

    const immediate = this.evaluate_wait_state(
      targetIds,
      input.batchId,
      input.mode,
      after,
      wakeOn,
      input.timeoutMs,
      waitToolName,
    );
    if (immediate) return immediate;

    if (input.timeoutMs === 0) {
      return this.build_wait_response(
        "timeout",
        targetIds,
        input.batchId,
        input.mode,
        after,
        wakeOn,
        input.timeoutMs,
        [],
        waitToolName,
      );
    }

    return new Promise<WaitResponse>((resolve) => {
      let timer: ReturnType<typeof setTimeout> | undefined;

      const on_abort = () => {
        this.waiters.delete(waiter);
        waiter.cleanup();
        resolve(
          this.build_wait_response(
            "timeout",
            targetIds,
            input.batchId,
            input.mode,
            after,
            wakeOn,
            input.timeoutMs,
            [],
            waitToolName,
          ),
        );
      };

      const waiter: EventWaiter = {
        targetIds,
        batchId: input.batchId,
        mode: input.mode,
        after,
        wakeOn,
        timeoutMs: input.timeoutMs,
        waitToolName,
        resolve,
        cleanup: () => {
          if (timer !== undefined) clearTimeout(timer);
          signal?.removeEventListener("abort", on_abort);
        },
      };

      timer = setTimeout(() => {
        this.waiters.delete(waiter);
        waiter.cleanup();
        const matching = this.collect_matching_events(targetIds, after, wakeOn);
        resolve(
          this.build_wait_response(
            "timeout",
            targetIds,
            input.batchId,
            input.mode,
            after,
            wakeOn,
            input.timeoutMs,
            matching,
            waitToolName,
          ),
        );
      }, input.timeoutMs);

      if (signal?.aborted) {
        on_abort();
        return;
      }
      signal?.addEventListener("abort", on_abort, { once: true });
      this.waiters.add(waiter);
    });
  }

  async shutdown(): Promise<void> {
    this.closed = true;
    for (const waiter of [...this.waiters]) {
      this.waiters.delete(waiter);
      waiter.cleanup();
      waiter.resolve(
        this.build_wait_response(
          "timeout",
          waiter.targetIds,
          waiter.batchId,
          waiter.mode,
          waiter.after,
          waiter.wakeOn,
          waiter.timeoutMs,
          [],
          waiter.waitToolName,
        ),
      );
    }
    await Promise.allSettled([...this.runs.values()].map((run) => this.dispose_single_run(run)));
  }

  private create_run_record(
    input: ParsedCreateRunInput,
    provider: string,
    model: string,
    batchId: string | null,
  ): ManagedRun {
    const runId = `run_${randomUUID()}`;
    return {
      runId,
      batchId,
      sessionId: `swarm-${runId}`,
      input,
      provider,
      model,
      createdAt: Date.now(),
      controller: new AbortController(),
      output: new OutputAccumulator(),
      status: "queued",
      steps: 0,
      toolCalls: 0,
      toolErrors: 0,
      startedAt: null,
      lastActivityAt: null,
      finishedAt: null,
      text: null,
      structured: undefined,
      usage: undefined,
      error: null,
      disposed: false,
      cancelReason: undefined,
      handle: undefined,
      structuredHandle: undefined,
      timeoutTimer: undefined,
      ttlTimer: undefined,
      activeTurn: undefined,
      disposal: undefined,
      lastTool: null,
      lastToolLane: null,
      waitingLeases: new Map(),
    };
  }

  private pump_batch(batch: ManagedBatch): void {
    while (batch.activeCount < batch.concurrency && batch.pendingQueue.length > 0) {
      const next = batch.pendingQueue.shift()!;
      if (next.status !== "queued") continue;
      batch.activeCount += 1;
      void this.launch_run(next).finally(() => {
        batch.activeCount -= 1;
        this.pump_batch(batch);
      });
    }
  }

  private async launch_run(run: ManagedRun): Promise<void> {
    if (run.controller.signal.aborted || run.status !== "queued") return;

    let llmLease;
    const llmWaitToken = Symbol("lane-wait");
    run.waitingLeases.set(llmWaitToken, { lane: "llm", since: Date.now() });
    try {
      llmLease = await this.lanes.acquire("llm", run.controller.signal);
    } catch (error) {
      run.waitingLeases.delete(llmWaitToken);
      if (run.controller.signal.aborted) {
        this.mark_cancelled(run, run.cancelReason ?? error_message(error));
      } else {
        this.mark_failed(run, error_message(error));
      }
      return;
    }
    run.waitingLeases.delete(llmWaitToken);

    if (run.controller.signal.aborted) {
      llmLease.release();
      this.mark_cancelled(run, run.cancelReason ?? "Cancelled before start.");
      return;
    }

    run.status = "running";
    const now = Date.now();
    run.startedAt = now;
    run.lastActivityAt = now;
    this.arm_run_timeout(run);
    this.emit_event(run, "run_started");

    try {
      // Hidden swarm sessions must not surface desktop completion banners / unread badges.
      if (!run.input.visible) {
        this.ctx.emit?.(DSP_MUTE_SESSION_EVENT, { sessionId: run.sessionId, muted: true });
      }
      const handle = await this.create_agent_for_run(run);
      if (run.controller.signal.aborted || run.disposed) {
        await handle.dispose().catch(() => {});
        this.mark_cancelled(run, run.cancelReason ?? "Cancelled during agent setup.");
        return;
      }

      run.handle = handle;
      const message = create_swarm_user_message(run.input.prompt);
      handle.agent.followup(message);
      await this.await_turn_settlement(run, handle.agent);
    } catch (error) {
      if (run.controller.signal.aborted || run.cancelReason !== undefined) {
        this.mark_cancelled(run, run.cancelReason ?? error_message(error));
      } else {
        this.mark_failed(run, error_message(error));
      }
    } finally {
      llmLease.release();
    }
  }

  private start_followup_tracking(run: ManagedRun): void {
    const handle = run.handle;
    if (!handle) return;
    const task = (async () => {
      let llmLease;
      try {
        llmLease = await this.lanes.acquire("llm", run.controller.signal);
        await this.await_turn_settlement(run, handle.agent);
      } catch (error) {
        if (run.controller.signal.aborted || run.cancelReason !== undefined) {
          this.mark_cancelled(run, run.cancelReason ?? error_message(error));
        } else {
          this.mark_failed(run, error_message(error));
        }
      } finally {
        llmLease?.release();
      }
    })();
    run.activeTurn = task;
  }

  private async await_turn_settlement(run: ManagedRun, agent: HostAgent): Promise<void> {
    await agent.whenIdle();
    this.clear_timeout_timer(run);

    if (is_terminal(run.status)) return;

    if (run.controller.signal.aborted || run.cancelReason !== undefined) {
      this.mark_cancelled(run, run.cancelReason ?? "Cancelled.");
      return;
    }

    const structuredResult = run.structuredHandle?.captured();
    if (run.input.schema !== undefined && structuredResult === undefined) {
      this.mark_failed(run, `Model finished without calling required "${STRUCTURED_OUTPUT_TOOL}" tool.`);
      return;
    }

    run.status = "completed";
    const now = Date.now();
    run.finishedAt = now;
    run.lastActivityAt = now;
    run.text = run.output.collect();
    if (structuredResult !== undefined) {
      run.structured = structuredResult.value;
    }

    this.emit_event(run, "turn_completed", {
      ...(run.text !== null ? { text: run.text } : {}),
      ...(run.structured !== undefined ? { structured: run.structured } : {}),
      steps: run.steps,
      ...(run.usage !== undefined ? { usage: run.usage } : {}),
      ...(run.startedAt !== null ? { durationMs: Math.max(0, run.finishedAt - run.startedAt) } : {}),
    });
    this.arm_idle_dispose_ttl(run);
  }

  private async create_agent_for_run(run: ManagedRun): Promise<HostAgentHandle> {
    const agentOptions = {
      provider: run.provider,
      model: run.model,
      ...(run.input.reasoningEffort !== undefined ? { reasoningEffort: run.input.reasoningEffort } : {}),
      ...(run.input.maxTokens !== undefined ? { maxTokens: run.input.maxTokens } : {}),
    };

    const setup = async (agentCtx: HostAgentContext, agent: HostAgent) => {
      await this.configure_agent_scope(run, agentCtx, agent);
    };

    const sessionDataSvc = this.ctx.get("sessionData");
    if (run.input.ephemeral && typeof this.ctx.agents.createFromData === "function" && sessionDataSvc) {
      const memoryData = new MemorySessionData(run.sessionId, sessionDataSvc as never, {
        ...(run.input.cwd !== undefined ? { cwd: run.input.cwd } : {}),
        origin: "side",
      });
      return this.ctx.agents.createFromData(memoryData, {
        agentOptions,
        signal: run.controller.signal,
        setup,
      });
    }

    return this.ctx.agents.create({
      sessionId: run.sessionId,
      meta: {
        ...(run.input.cwd !== undefined ? { cwd: run.input.cwd } : {}),
        ...(!run.input.visible ? { origin: "side" as const } : {}),
      },
      agentOptions,
      signal: run.controller.signal,
      setup,
    });
  }

  private async configure_agent_scope(run: ManagedRun, agentCtx: HostAgentContext, agent: HostAgent): Promise<void> {
    // 1. Seed non-interactive approval and OS sandbox policy directly on the session log.
    const sandboxMode = run.input.profile === "workspace" ? "workspace-write" : "read-only";
    agent.session.append("approval/policy", { policy: "never", source: "delegation" });
    agent.session.append("sandbox/mode", { mode: sandboxMode, source: "delegation" });
    agent.session.append(SWARM_META_EVENT, {
      runId: run.runId,
      ...(run.batchId !== null ? { batchId: run.batchId } : {}),
      ...(run.input.label !== undefined ? { label: run.input.label } : {}),
      profile: run.input.profile,
      ephemeral: run.input.ephemeral,
      createdAt: run.createdAt,
    });

    // 2. Mount the lean native preset when tools are requested on preset-routed hosts (e.g. BSH Web).
    const desired = run.input.allowTools ?? PROFILE_ALLOWED_TOOLS[run.input.profile];
    const wantsTools = desired.length > 0;
    if (wantsTools) {
      const presets = this.ctx.get<HostAgentPresetsService>("agentPresets");
      if (presets && typeof presets.mount === "function") {
        try {
          await presets.mount(agentCtx, SWARM_NATIVE_PRESET_ID);
        } catch (error) {
          this.ctx.logger?.warn(`dsh-swarm: failed to mount preset "${SWARM_NATIVE_PRESET_ID}": ${error_message(error)}`);
        }
      }
    }

    // 3. Restrict inherited host/preset tools strictly to the requested profile or explicit whitelist.
    const allow = this.resolve_inherited_allow_list(agentCtx, agent, desired);
    agentCtx.tools.restrict({ allow });

    // 4. Configure lean complete system prompt so swarm workers don't pay desktop prompt overhead.
    if (!wantsTools) {
      agentCtx.systemPrompt.suppressRuntimeContext?.();
    }
    const baseSystem =
      run.input.system ?? (wantsTools ? DEFAULT_TOOL_SYSTEM_PROMPT : DEFAULT_PURE_SYSTEM_PROMPT);
    const systemText =
      run.input.schema !== undefined ? `${baseSystem}\n\n${STRUCTURED_OUTPUT_INSTRUCTION}` : baseSystem;
    agentCtx.systemPrompt.section({
      name: "swarm:instructions",
      order: 0,
      text: systemText,
      complete: true,
      interpolate: false,
    });

    // 5. Optional scoped structured_output tool (registered on agentCtx so it stays visible past restrict()).
    if (run.input.schema !== undefined) {
      run.structuredHandle = attach_structured_output(agentCtx, run.input.schema);
    }

    // 5. Resource lane scheduler around every tool execution for THIS swarm agent only.
    agentCtx.on(
      "tools/execute",
      async (exec: HostToolDispatchExecution, next: () => Promise<HostToolExecutionResult>) => {
        const lane = classify_tool_lane(exec.name);
        run.lastTool = exec.name;
        run.lastToolLane = lane;
        run.toolCalls += 1;
        run.lastActivityAt = Date.now();
        if (lane === null) {
          try {
            const result = await next();
            if (result?.isError) run.toolErrors += 1;
            run.lastActivityAt = Date.now();
            return result;
          } catch (error) {
            run.toolErrors += 1;
            run.lastActivityAt = Date.now();
            throw error;
          }
        }

        const startedAt = performance.now();
        const waitToken = Symbol("lane-wait");
        run.waitingLeases.set(waitToken, { lane, since: Date.now() });
        let lease;
        try {
          lease = await this.lanes.acquire(lane, exec.signal);
        } finally {
          run.waitingLeases.delete(waitToken);
        }
        try {
          this.emit_event(run, "tool_started", {
            toolName: exec.name,
            lane,
            queuedMs: lease.queuedMs,
            steps: run.steps,
          });
          try {
            const result = await next();
            const isError = Boolean(result?.isError);
            if (isError) run.toolErrors += 1;
            run.lastActivityAt = Date.now();
            this.emit_event(run, "tool_finished", {
              toolName: exec.name,
              lane,
              queuedMs: lease.queuedMs,
              durationMs: Math.max(0, Math.round(performance.now() - startedAt)),
              isError,
              steps: run.steps,
            });
            return result;
          } catch (error) {
            run.toolErrors += 1;
            run.lastActivityAt = Date.now();
            this.emit_event(run, "tool_finished", {
              toolName: exec.name,
              lane,
              queuedMs: lease.queuedMs,
              durationMs: Math.max(0, Math.round(performance.now() - startedAt)),
              isError: true,
              error: error_message(error),
              steps: run.steps,
            });
            throw error;
          }
        } finally {
          lease.release();
        }
      },
    );

    // 6. Cap oversized tool outputs for ephemeral runs to protect host heap memory.
    if (run.input.ephemeral) {
      agentCtx.on(
        "tools/post-execute",
        async (
          _exec: unknown,
          result: Readonly<HostToolExecutionResult>,
          next: () => Promise<unknown>,
        ) => {
          if (!result?.content || !Array.isArray(result.content)) return next();
          let totalChars = 0;
          for (const block of result.content) {
            if (block.type === "text" && typeof block.text === "string") totalChars += block.text.length;
          }
          if (totalChars <= MAX_TOOL_OUTPUT_CHARS) return next();

          const combined = extract_text_from_blocks(result.content);
          const head = combined.slice(0, MAX_TOOL_OUTPUT_CHARS - 200);
          return {
            kind: "replace",
            content: [
              {
                type: "text",
                text: `${head}\n...[dsh-swarm truncated ${totalChars - head.length} chars to protect host memory]`,
              },
            ],
          };
        },
      );
    }

    // 7. Enforce optional caller-specified maxSteps guard before entering new steps.
    if (run.input.maxSteps !== undefined) {
      const maxSteps = run.input.maxSteps;
      agentCtx.on(
        "agent/pre-step",
        async (
          payload: { readonly step?: number } | undefined,
          next: () => Promise<unknown>,
        ) => {
          const nextStep = typeof payload?.step === "number" ? payload.step : run.steps + 1;
          if (nextStep > maxSteps) {
            const reason = `Exceeded maxSteps limit (${maxSteps}).`;
            this.mark_failed(run, reason);
            agent.cancel({ kind: "hook", reason });
            return { kind: "reject" };
          }
          return next();
        },
      );
    }

    // 8. Fold session events for step count, assistant output, token usage, and terminal errors.
    agentCtx.on("session/event", (_session: unknown, event: HostSessionEvent) => {
      if (!event || typeof event !== "object") return;
      if (event.type === "step/start") {
        run.steps += 1;
        run.lastActivityAt = Date.now();
      } else if (
        event.type === "assistant/message" ||
        event.type === "assistant/attempt" ||
        event.type === "turn/end"
      ) {
        run.lastActivityAt = Date.now();
      }
      run.output.push(event);
      const usage = extract_usage(event.data ?? {});
      if (usage) {
        run.usage = merge_usage(run.usage, usage);
      }
      if (event.type === "turn/end") {
        const reason = event.data?.reason as { readonly kind?: string; readonly error?: { readonly message?: string }; readonly message?: string } | undefined;
        if (reason?.kind === "error") {
          const msg = reason.error?.message ?? reason.message ?? "Turn ended with error.";
          if (!is_terminal(run.status)) {
            this.mark_failed(run, msg);
          }
        }
      }
    });
  }

  private resolve_inherited_allow_list(
    agentCtx: HostAgentContext,
    agent: HostAgent,
    desired: readonly string[],
  ): string[] {
    if (desired.length === 0) return [];
    const available = agentCtx.tools.getAll?.(agent);
    if (!available) return [...desired];
    const availableSet = new Set(available.map((item) => item.name));
    return desired.filter((name) => availableSet.has(name));
  }

  private cancel_single_run(run: ManagedRun, reason: string): void {
    run.cancelReason = reason;
    run.controller.abort(reason);
    this.clear_timeout_timer(run);

    if (run.handle) {
      try {
        run.handle.agent.cancel({ kind: "hook", reason });
      } catch {
        // Ignore cancellation errors if agent is already tearing down.
      }
    }

    if (run.status === "queued" || run.status === "running") {
      this.mark_cancelled(run, reason);
    }
  }

  private async dispose_single_run(run: ManagedRun): Promise<void> {
    if (run.disposal) return run.disposal;
    run.disposal = (async () => {
      this.clear_timeout_timer(run);
      this.clear_ttl_timer(run);
      if (!is_terminal(run.status)) {
        this.cancel_single_run(run, "Disposed by caller.");
      }
      const handle = run.handle;
      run.handle = undefined;
      run.disposed = true;
      this.prune_disposed_history();
      if (handle) {
        await handle.dispose().catch(() => {});
      }
    })();
    return run.disposal;
  }

  private mark_failed(run: ManagedRun, message: string): void {
    if (is_terminal(run.status)) return;
    this.clear_timeout_timer(run);
    run.status = "failed";
    const now = Date.now();
    run.finishedAt = now;
    run.lastActivityAt = now;
    run.error = message;
    run.text = run.output.collect();
    this.emit_event(run, "run_failed", {
      error: message,
      steps: run.steps,
      ...(run.usage !== undefined ? { usage: run.usage } : {}),
    });
    this.arm_idle_dispose_ttl(run);
  }

  private mark_cancelled(run: ManagedRun, reason: string): void {
    if (is_terminal(run.status)) return;
    this.clear_timeout_timer(run);
    run.status = "cancelled";
    const now = Date.now();
    run.finishedAt = now;
    run.lastActivityAt = now;
    run.error = reason;
    run.text = run.output.collect();
    this.emit_event(run, "run_cancelled", {
      reason,
      steps: run.steps,
      ...(run.usage !== undefined ? { usage: run.usage } : {}),
    });
    this.arm_idle_dispose_ttl(run);
  }

  private arm_run_timeout(run: ManagedRun): void {
    this.clear_timeout_timer(run);
    if (run.input.timeoutMs === undefined) return;
    const timeoutMs = run.input.timeoutMs;
    run.timeoutTimer = setTimeout(() => {
      const reason = `Run timed out after ${timeoutMs} ms.`;
      this.cancel_single_run(run, reason);
    }, timeoutMs);
  }

  private clear_timeout_timer(run: ManagedRun): void {
    if (run.timeoutTimer !== undefined) {
      clearTimeout(run.timeoutTimer);
      run.timeoutTimer = undefined;
    }
  }

  private arm_idle_dispose_ttl(run: ManagedRun): void {
    if (this.ephemeralTtlMs <= 0 || run.disposed) return;
    this.clear_ttl_timer(run);
    run.ttlTimer = setTimeout(() => {
      void this.dispose_single_run(run);
    }, this.ephemeralTtlMs);
    run.ttlTimer.unref?.();
  }

  private clear_ttl_timer(run: ManagedRun): void {
    if (run.ttlTimer !== undefined) {
      clearTimeout(run.ttlTimer);
      run.ttlTimer = undefined;
    }
  }

  private emit_event(
    run: ManagedRun,
    kind: SwarmEventKind,
    extra: Partial<Omit<SwarmEvent, "seq" | "runId" | "batchId" | "kind" | "time">> = {},
  ): void {
    this.eventSeq += 1;
    const event: SwarmEvent = {
      seq: this.eventSeq,
      runId: run.runId,
      batchId: run.batchId,
      kind,
      time: Date.now(),
      ...extra,
    };
    this.events.push(event);
    if (this.events.length > 10_000) {
      this.events.splice(0, this.events.length - 5_000);
    }
    this.notify_waiters();
  }

  private notify_waiters(): void {
    for (const waiter of [...this.waiters]) {
      const response = this.evaluate_wait_state(
        waiter.targetIds,
        waiter.batchId,
        waiter.mode,
        waiter.after,
        waiter.wakeOn,
        waiter.timeoutMs,
        waiter.waitToolName,
      );
      if (response) {
        this.waiters.delete(waiter);
        waiter.cleanup();
        waiter.resolve(response);
      }
    }
  }

  private evaluate_wait_state(
    targetIds: ReadonlySet<string>,
    batchId: string | undefined,
    mode: "any" | "all",
    after: number,
    wakeOn: ReadonlySet<WakeOnKind>,
    timeoutMs: number,
    waitToolName: string,
  ): WaitResponse | undefined {
    const runs = [...targetIds].map((id) => this.runs.get(id)!).filter(Boolean);
    const allDone = runs.length > 0 && runs.every((run) => is_terminal(run.status));
    const matching = this.collect_matching_events(targetIds, after, wakeOn);
    const hasTerminalEvent = matching.some(
      (ev) => ev.kind === "turn_completed" || ev.kind === "run_failed" || ev.kind === "run_cancelled",
    );
    const hasRequestedProgress = matching.some(
      (ev) => (ev.kind === "tool_started" || ev.kind === "tool_finished") && wakeOn.has(ev.kind),
    );

    if (mode === "all") {
      if (allDone) {
        return this.build_wait_response("all_terminal", targetIds, batchId, mode, after, wakeOn, timeoutMs, matching, waitToolName);
      }
      if (hasRequestedProgress) {
        return this.build_wait_response("event", targetIds, batchId, mode, after, wakeOn, timeoutMs, matching, waitToolName);
      }
      return undefined;
    }

    // mode === "any"
    if (allDone) {
      return this.build_wait_response("all_terminal", targetIds, batchId, mode, after, wakeOn, timeoutMs, matching, waitToolName);
    }
    if (hasTerminalEvent) {
      return this.build_wait_response("terminal", targetIds, batchId, mode, after, wakeOn, timeoutMs, matching, waitToolName);
    }
    if (hasRequestedProgress) {
      return this.build_wait_response("event", targetIds, batchId, mode, after, wakeOn, timeoutMs, matching, waitToolName);
    }
    if (after === 0 && runs.some((run) => is_terminal(run.status))) {
      return this.build_wait_response("terminal", targetIds, batchId, mode, after, wakeOn, timeoutMs, matching, waitToolName);
    }
    return undefined;
  }

  private collect_matching_events(
    targetIds: ReadonlySet<string>,
    after: number,
    wakeOn: ReadonlySet<WakeOnKind>,
  ): SwarmEvent[] {
    const matched: SwarmEvent[] = [];
    for (const ev of this.events) {
      if (ev.seq <= after) continue;
      if (!targetIds.has(ev.runId)) continue;
      if (
        ev.kind === "turn_completed" ||
        ev.kind === "run_failed" ||
        ev.kind === "run_cancelled" ||
        ((ev.kind === "tool_started" || ev.kind === "tool_finished") && wakeOn.has(ev.kind))
      ) {
        matched.push(ev);
      }
    }
    return matched;
  }

  private build_wait_response(
    wokeReason: WaitResponse["wokeReason"],
    targetIds: ReadonlySet<string>,
    batchId: string | undefined,
    mode: "any" | "all",
    after: number,
    wakeOn: ReadonlySet<WakeOnKind>,
    timeoutMs: number,
    events: SwarmEvent[],
    waitToolName = "wait_for_event",
  ): WaitResponse {
    const runs = [...targetIds]
      .map((id) => this.runs.get(id))
      .filter((run): run is ManagedRun => Boolean(run))
      .map((run) => this.snapshot_run(run));

    const allDone = runs.length > 0 && runs.every((run) => is_terminal(run.status));
    const cursor = events.length > 0 ? events[events.length - 1]!.seq : Math.max(after, this.eventSeq);

    const nextCall: WaitResponse["nextCall"] = allDone
      ? null
      : {
          tool: waitToolName,
          arguments: {
            ...(batchId !== undefined ? { batchId } : { ids: [...targetIds] }),
            mode,
            after: cursor,
            ...(wakeOn.size > 0 ? { wakeOn: [...wakeOn] } : {}),
            timeoutMs,
          },
        };

    return {
      wokeReason,
      cursor,
      events,
      runs,
      allDone,
      nextCall,
    };
  }

  private resolve_target_runs(runId?: string, batchId?: string): ManagedRun[] {
    if (batchId) {
      const batch = this.batches.get(batchId);
      if (!batch) throw new SwarmHttpError(404, "batch_not_found", `Unknown batchId: ${batchId}`);
      return batch.runIds.map((id) => this.runs.get(id)!).filter(Boolean);
    }
    if (runId) {
      const run = this.runs.get(runId);
      if (!run) throw new SwarmHttpError(404, "run_not_found", `Unknown runId: ${runId}`);
      return [run];
    }
    throw new SwarmHttpError(400, "invalid_request", "Either runId or batchId is required.");
  }

  private resolve_wait_targets(ids?: readonly string[], batchId?: string): ManagedRun[] {
    if (batchId) {
      return this.resolve_target_runs(undefined, batchId);
    }
    if (!ids || ids.length === 0) {
      throw new SwarmHttpError(400, "invalid_request", "Either batchId or ids is required.");
    }
    return ids.map((id) => {
      const run = this.runs.get(id);
      if (!run) throw new SwarmHttpError(404, "run_not_found", `Unknown runId: ${id}`);
      return run;
    });
  }

  private snapshot_run(run: ManagedRun): RunSnapshot {
    const now = Date.now();
    const endTime = run.finishedAt ?? (run.startedAt !== null ? now : null);
    const elapsedMs =
      run.startedAt !== null && endTime !== null ? Math.max(0, endTime - run.startedAt) : null;
    const idleMs =
      run.status === "running" && run.lastActivityAt !== null ? Math.max(0, now - run.lastActivityAt) : null;

    let waitingLane: LaneName | null = null;
    let earliestWaitSince: number | null = null;
    for (const entry of run.waitingLeases.values()) {
      if (earliestWaitSince === null || entry.since < earliestWaitSince) {
        earliestWaitSince = entry.since;
        waitingLane = entry.lane;
      }
    }
    const waitingMs = earliestWaitSince !== null ? Math.max(0, now - earliestWaitSince) : null;

    return {
      runId: run.runId,
      batchId: run.batchId,
      sessionId: run.sessionId,
      label: run.input.label ?? null,
      provider: run.provider,
      model: run.model,
      profile: run.input.profile,
      ephemeral: run.input.ephemeral,
      status: run.status,
      steps: run.steps,
      maxSteps: run.input.maxSteps ?? null,
      timeoutMs: run.input.timeoutMs ?? null,
      toolCalls: run.toolCalls,
      toolErrors: run.toolErrors,
      lastTool: run.lastTool,
      lastToolLane: run.lastToolLane,
      waitingLane,
      waitingMs,
      createdAt: run.createdAt,
      startedAt: run.startedAt,
      lastActivityAt: run.lastActivityAt,
      finishedAt: run.finishedAt,
      elapsedMs,
      idleMs,
      text: run.text,
      ...(run.structured !== undefined ? { structured: run.structured } : {}),
      ...(run.usage !== undefined ? { usage: run.usage } : {}),
      error: run.error,
      disposed: run.disposed,
    };
  }

  private snapshot_observatory_run(run: ManagedRun): ObservatoryRun {
    return this.snapshot_run(run);
  }

  private batch_recency(batch: ManagedBatch): number {
    let newest = 0;
    for (const runId of batch.runIds) {
      const run = this.runs.get(runId);
      if (run && run.createdAt > newest) newest = run.createdAt;
    }
    return newest;
  }

  private snapshot_batch(batch: ManagedBatch): BatchSnapshot {
    const runs = batch.runIds
      .map((id) => this.runs.get(id))
      .filter((run): run is ManagedRun => Boolean(run))
      .map((run) => this.snapshot_run(run));

    let queued = 0;
    let running = 0;
    let completed = 0;
    let failed = 0;
    let cancelled = 0;
    for (const run of runs) {
      if (run.status === "queued") queued += 1;
      else if (run.status === "running") running += 1;
      else if (run.status === "completed") completed += 1;
      else if (run.status === "failed") failed += 1;
      else if (run.status === "cancelled") cancelled += 1;
    }

    return {
      batchId: batch.batchId,
      label: batch.label,
      concurrency: batch.concurrency,
      total: runs.length,
      queued,
      running,
      completed,
      failed,
      cancelled,
      done: queued === 0 && running === 0,
      runIds: [...batch.runIds],
      runs,
    };
  }
}
