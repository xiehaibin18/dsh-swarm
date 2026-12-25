import {
  build_js_tool_description,
  build_wait_tool_description,
  create_batch_input,
  create_run_input,
  NATIVE_SWARM_TOOL_NAMES,
  repl_args,
  wait_input,
  type ParsedCreateRunInput,
  type ReplMethod,
} from "@herbin/dsh-swarm-protocol";
import {
  create_quickjs_engine_factory,
  format_repl_value,
  open_swarm_repl,
  type ReplEngineFactory,
  type SwarmReplHandle,
} from "@herbin/dsh-swarm-repl";
import { z } from "zod";
import type { HostContentBlock, HostContext, HostToolRunContext } from "./host-types.ts";
import type { SwarmManager } from "./runner.ts";

const SYNC_RUN_WAIT_MS = 35_000;
const DEFAULT_REPL_IDLE_TTL_MS = 30 * 60_000;

const swarm_js_args_schema = z.object({
  code: z.string().min(1).max(64_000),
});

class NativeToolArgsError extends Error {
  readonly code = "INVALID_ARGS";
  constructor(message: string) {
    super(message);
    this.name = "ToolArgsError";
  }
}

export interface NativeSwarmToolsOptions {
  readonly replIdleTtlMs?: number;
  readonly engineFactory?: ReplEngineFactory;
  readonly evaluationTimeoutMs?: number;
}

interface SessionReplEntry {
  readonly repl: SwarmReplHandle;
  idleTimer: ReturnType<typeof setTimeout> | undefined;
}

function to_lossless_json<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}

function apply_default_cwd(
  task: ParsedCreateRunInput,
  callerCwd: string | undefined,
): ParsedCreateRunInput {
  const needsWorkspace =
    task.profile !== "none" ||
    (task.allowTools?.length ?? 0) > 0 ||
    (task.runtime !== undefined && task.runtime !== "none");
  if (task.cwd !== undefined || callerCwd === undefined || !needsWorkspace) {
    return task;
  }
  return { ...task, cwd: callerCwd };
}

function create_in_process_dispatcher(
  manager: SwarmManager,
  get_caller_cwd: () => string | undefined,
) {
  return async (method: ReplMethod, supplied: unknown[]): Promise<unknown> => {
    switch (method) {
      case "help": {
        throw new Error("help is handled directly by the REPL wrapper.");
      }
      case "health": {
        repl_args.health.parse(supplied);
        return manager.get_health();
      }
      case "models": {
        repl_args.models.parse(supplied);
        return manager.list_models();
      }
      case "spawn": {
        const [raw] = repl_args.spawn.parse(supplied);
        const input = apply_default_cwd(create_run_input.parse(raw), get_caller_cwd());
        return manager.create_run(input);
      }
      case "run": {
        const [raw] = repl_args.run.parse(supplied);
        const input = apply_default_cwd(create_run_input.parse(raw), get_caller_cwd());
        const created = await manager.create_run(input);
        const waitMs = Math.min(input.timeoutMs ?? SYNC_RUN_WAIT_MS, SYNC_RUN_WAIT_MS);
        const waited = await manager.wait(
          wait_input.parse({ ids: [created.runId], mode: "all", timeoutMs: waitMs }),
          undefined,
          NATIVE_SWARM_TOOL_NAMES.wait,
        );
        return waited.runs[0] ?? created;
      }
      case "batch": {
        const [rawTasks, opts] = repl_args.batch.parse(supplied);
        const callerCwd = get_caller_cwd();
        const parsed = create_batch_input.parse({
          tasks: rawTasks,
          ...(opts?.concurrency !== undefined ? { concurrency: opts.concurrency } : {}),
          ...(opts?.label !== undefined ? { label: opts.label } : {}),
        });
        return manager.create_batch({
          ...parsed,
          tasks: parsed.tasks.map((task) => apply_default_cwd(task, callerCwd)),
        });
      }
      case "wait": {
        const [raw] = repl_args.wait.parse(supplied);
        const parsed = wait_input.parse({
          ...raw,
          timeoutMs: Math.min(raw.timeoutMs ?? SYNC_RUN_WAIT_MS, SYNC_RUN_WAIT_MS),
        });
        return manager.wait(parsed, undefined, NATIVE_SWARM_TOOL_NAMES.wait);
      }
      case "result": {
        const [runId] = repl_args.result.parse(supplied);
        return manager.get_run_snapshot(runId);
      }
      case "results": {
        const [batchId] = repl_args.results.parse(supplied);
        return manager.get_batch_snapshot(batchId);
      }
      case "send": {
        const [runId, prompt, opts] = repl_args.send.parse(supplied);
        return manager.send_to_run(runId, prompt, opts?.mode ?? "followup");
      }
      case "cancel": {
        const [id, reason] = repl_args.cancel.parse(supplied);
        const target = id.startsWith("batch_") ? { batchId: id } : { runId: id };
        return manager.cancel({
          ...target,
          ...(reason !== undefined ? { reason } : {}),
        });
      }
      case "dispose": {
        const [id] = repl_args.dispose.parse(supplied);
        const target = id.startsWith("batch_") ? { batchId: id } : { runId: id };
        return manager.dispose(target);
      }
    }
  };
}

function resolve_session_key(exec: HostToolRunContext): string {
  return exec.agent?.id ?? exec.agent?.session?.id ?? "default";
}

function assert_not_swarm_worker(manager: SwarmManager, exec: HostToolRunContext, toolName: string): void {
  const agentId = exec.agent?.id;
  const sessionId = exec.agent?.session?.id;
  if (manager.is_swarm_session(agentId) || manager.is_swarm_session(sessionId)) {
    throw new Error(`Swarm worker sessions are not permitted to invoke ${toolName}.`);
  }
}

export function register_native_swarm_tools(
  ctx: HostContext,
  manager: SwarmManager,
  options: NativeSwarmToolsOptions = {},
): () => void {
  if (!ctx.tools) return () => {};

  const idleTtlMs = options.replIdleTtlMs ?? DEFAULT_REPL_IDLE_TTL_MS;
  const sessions = new Map<string, SessionReplEntry>();
  const sessionCwd = new Map<string, string | undefined>();
  let sharedFactoryPromise: Promise<ReplEngineFactory> | undefined = options.engineFactory
    ? Promise.resolve(options.engineFactory)
    : undefined;
  let disposed = false;

  const get_factory = (): Promise<ReplEngineFactory> => {
    if (!sharedFactoryPromise) {
      sharedFactoryPromise = create_quickjs_engine_factory().catch((error) => {
        sharedFactoryPromise = undefined;
        throw error;
      });
    }
    return sharedFactoryPromise;
  };

  const close_session = (sessionKey: string): void => {
    const entry = sessions.get(sessionKey);
    if (!entry) return;
    sessions.delete(sessionKey);
    sessionCwd.delete(sessionKey);
    if (entry.idleTimer !== undefined) {
      clearTimeout(entry.idleTimer);
    }
    entry.repl.close();
  };

  const touch_session = (sessionKey: string, entry: SessionReplEntry): void => {
    if (entry.idleTimer !== undefined) {
      clearTimeout(entry.idleTimer);
    }
    if (idleTtlMs > 0 && Number.isFinite(idleTtlMs)) {
      entry.idleTimer = setTimeout(() => {
        close_session(sessionKey);
      }, idleTtlMs);
      entry.idleTimer.unref?.();
    }
  };

  const get_or_create_repl = async (sessionKey: string): Promise<SwarmReplHandle> => {
    const existing = sessions.get(sessionKey);
    if (existing && !existing.repl.is_closed()) {
      touch_session(sessionKey, existing);
      return existing.repl;
    }

    const factory = await get_factory();
    if (disposed) {
      throw new Error("dsh-swarm native tools are disposed.");
    }
    // Re-check after async factory resolution in case a concurrent call created it.
    const raced = sessions.get(sessionKey);
    if (raced && !raced.repl.is_closed()) {
      touch_session(sessionKey, raced);
      return raced.repl;
    }

    const dispatch = create_in_process_dispatcher(manager, () => sessionCwd.get(sessionKey));
    const repl = await open_swarm_repl(dispatch, {
      engineFactory: factory,
      toolNames: NATIVE_SWARM_TOOL_NAMES,
      progressiveDisclosure: true,
      ...(options.evaluationTimeoutMs !== undefined ? { timeoutMs: options.evaluationTimeoutMs } : {}),
    });

    const entry: SessionReplEntry = { repl, idleTimer: undefined };
    sessions.set(sessionKey, entry);
    touch_session(sessionKey, entry);
    return repl;
  };

  const disposeJsTool = ctx.tools.register({
    name: NATIVE_SWARM_TOOL_NAMES.js,
    description: build_js_tool_description(NATIVE_SWARM_TOOL_NAMES),
    parameters: {
      type: "object",
      properties: {
        code: {
          type: "string",
          description:
            "JavaScript code to run in this session's persistent QuickJS swarm REPL (1..64000 chars).",
        },
      },
      required: ["code"],
      additionalProperties: false,
    },
    host: "independent",
    output: {
      schema: {
        type: "object",
        properties: {
          text: { type: "string" },
          notes: {
            type: "array",
            items: { type: "string" },
          },
        },
        required: ["text"],
        additionalProperties: false,
      },
      render: (_args, rawValue): readonly HostContentBlock[] => {
        const value = rawValue as { text: string; notes?: readonly string[] };
        const blocks: HostContentBlock[] = [{ type: "text", text: value.text }];
        if (Array.isArray(value.notes)) {
          for (const note of value.notes) {
            blocks.push({ type: "text", text: note });
          }
        }
        return blocks;
      },
    },
    presentCall(rawArgs) {
      const code =
        rawArgs && typeof rawArgs === "object" && typeof (rawArgs as { code?: unknown }).code === "string"
          ? (rawArgs as { code: string }).code
          : undefined;
      return {
        card: "generic",
        kind: "execute",
        title: "Run swarm REPL",
        ...(code !== undefined ? { rawInput: code } : {}),
      };
    },
    async execute(rawArgs: unknown, exec: HostToolRunContext) {
      assert_not_swarm_worker(manager, exec, NATIVE_SWARM_TOOL_NAMES.js);
      const parsed = swarm_js_args_schema.safeParse(rawArgs);
      if (!parsed.success) {
        throw new NativeToolArgsError(parsed.error.issues.map((i) => i.message).join("; "));
      }

      const sessionKey = resolve_session_key(exec);
      sessionCwd.set(sessionKey, exec.agent?.session?.header?.cwd);
      const repl = await get_or_create_repl(sessionKey);
      const { value, notes } = await repl.evaluate_with_notes(parsed.data.code);
      const text = format_repl_value(value);
      return notes.length > 0 ? { text, notes: [...notes] } : { text };
    },
  });

  const disposeWaitTool = ctx.tools.register({
    name: NATIVE_SWARM_TOOL_NAMES.wait,
    description: build_wait_tool_description(NATIVE_SWARM_TOOL_NAMES),
    parameters: {
      type: "object",
      properties: {
        batchId: {
          type: "string",
          description: "Batch ID returned by swarm.batch(...).",
        },
        ids: {
          type: "array",
          items: { type: "string" },
          description: "One or more runIds returned by swarm.spawn(...) or swarm.batch(...).",
        },
        mode: {
          type: "string",
          enum: ["any", "all"],
          default: "any",
          description: "Wake when any target run finishes ('any') or all target runs are terminal ('all').",
        },
        after: {
          type: "integer",
          description: "Event sequence cursor from the previous wait response.",
        },
        wakeOn: {
          type: "array",
          items: {
            type: "string",
            enum: ["tool_started", "tool_finished"],
          },
          description: "Optional mid-run tool events to wake on before terminal completion.",
        },
        timeoutMs: {
          type: "integer",
          default: 50_000,
          description: "Wait budget in milliseconds (0..1800000, default 50000).",
        },
      },
      additionalProperties: false,
    },
    host: "independent",
    isConcurrencySafe: () => true,
    output: {
      schema: {
        type: "object",
        additionalProperties: true,
      },
      render: (_args, value): readonly HostContentBlock[] => [
        { type: "text", text: JSON.stringify(value) },
      ],
    },
    presentCall(rawArgs) {
      const args = rawArgs && typeof rawArgs === "object" ? (rawArgs as Record<string, unknown>) : undefined;
      const target =
        typeof args?.batchId === "string"
          ? args.batchId
          : Array.isArray(args?.ids)
            ? `${args.ids.length} run(s)`
            : undefined;
      return {
        card: "generic",
        kind: "read",
        title: target ? `Wait for swarm (${target})` : "Wait for swarm",
        ...(args !== undefined ? { rawInput: args } : {}),
      };
    },
    async execute(rawArgs: unknown, exec: HostToolRunContext) {
      assert_not_swarm_worker(manager, exec, NATIVE_SWARM_TOOL_NAMES.wait);
      const parsed = wait_input.safeParse(rawArgs);
      if (!parsed.success) {
        throw new NativeToolArgsError(parsed.error.issues.map((i) => i.message).join("; "));
      }
      const result = await manager.wait(parsed.data, exec.signal, NATIVE_SWARM_TOOL_NAMES.wait);
      return to_lossless_json(result);
    },
  });

  const offAgentDisposed = ctx.on("agent/disposed", (payload: { agent?: { id?: string } } | undefined) => {
    const id = payload?.agent?.id;
    if (id) close_session(id);
  });

  const offSessionDisposed = ctx.on("session/disposed", (session: { id?: string } | undefined) => {
    const id = session?.id;
    if (id) close_session(id);
  });

  return () => {
    disposed = true;
    disposeJsTool();
    disposeWaitTool();
    offAgentDisposed();
    offSessionDisposed();
    for (const key of [...sessions.keys()]) {
      close_session(key);
    }
  };
}
