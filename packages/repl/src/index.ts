import {
  MCP_SWARM_TOOL_NAMES,
  ProgressiveDisclosureTracker,
  render_core_guide,
  render_full_guide,
  repl_args,
  repl_help,
  repl_methods,
  type ReplMethod,
  type SwarmToolNames,
} from "@herbin/dsh-swarm-protocol";
import {
  create_quickjs_engine_factory,
  ReplTimeoutError,
  type ReplDispatch,
  type ReplEngine,
  type ReplEngineFactory,
} from "./engine.ts";

export {
  create_quickjs_engine_factory,
  ReplTimeoutError,
  resolve_quickjs_wasm_path,
  type QuickJsEngineFactoryOptions,
  type ReplDispatch,
  type ReplEngine,
  type ReplEngineFactory,
} from "./engine.ts";

const DEFAULT_EVALUATION_TIMEOUT_MS = 45_000;

export interface SwarmReplOptions {
  readonly timeoutMs?: number;
  readonly engineFactory?: ReplEngineFactory;
  readonly toolNames?: SwarmToolNames;
  readonly progressiveDisclosure?: boolean;
}

export interface SwarmReplEvaluation {
  readonly value: unknown;
  readonly notes: readonly string[];
}

export interface SwarmReplHandle {
  evaluate(code: string): Promise<unknown>;
  evaluate_with_notes(code: string): Promise<SwarmReplEvaluation>;
  close(): void;
  is_closed(): boolean;
}

export function format_help_response(
  supplied: unknown[],
  toolNames: SwarmToolNames = MCP_SWARM_TOOL_NAMES,
): unknown {
  const [topic] = repl_args.help.parse(supplied);
  if (topic === "guide" || topic === "all") {
    return render_full_guide(toolNames);
  }
  if (topic !== undefined) {
    return repl_help[topic];
  }
  return {
    methods: repl_methods,
    usage: "await swarm.help('batch') | await swarm.help('guide')",
    guide: render_core_guide(toolNames),
  };
}

export function format_repl_value(value: unknown): string {
  return typeof value === "string" ? value : (JSON.stringify(value, null, 2) ?? "undefined");
}

export async function open_swarm_repl(
  dispatch: ReplDispatch,
  options: SwarmReplOptions = {},
): Promise<SwarmReplHandle> {
  const timeoutMs = options.timeoutMs ?? DEFAULT_EVALUATION_TIMEOUT_MS;
  const toolNames = options.toolNames ?? MCP_SWARM_TOOL_NAMES;
  const enableDisclosure = options.progressiveDisclosure ?? true;
  const factory = options.engineFactory ?? (await create_quickjs_engine_factory());
  const tracker = new ProgressiveDisclosureTracker(toolNames);

  const tracked_dispatch: ReplDispatch = async (method: ReplMethod, args: unknown[]) => {
    if (method === "help") {
      if (enableDisclosure) {
        tracker.record_call(method, args);
      }
      return format_help_response(args, toolNames);
    }

    const result = await dispatch(method, args);
    if (enableDisclosure) {
      tracker.record_call(method, args);
    }
    return result;
  };

  let current: ReplEngine | undefined;
  let closed = false;
  let tail = Promise.resolve();

  async function evaluate_internal(code: string): Promise<SwarmReplEvaluation> {
    if (!closed && !current) {
      current = await factory.create(tracked_dispatch);
    }
    if (closed || !current) {
      throw new Error("REPL closed.");
    }
    try {
      const value = await current.evaluate(code, timeoutMs);
      const notes = enableDisclosure ? tracker.drain_notes() : [];
      return { value, notes };
    } catch (error) {
      if (error instanceof ReplTimeoutError) {
        current.dispose();
        current = undefined;
        tracker.reset();
        return {
          value: {
            event: "evaluationTimeout",
            completed: false,
            bindingsReset: true,
            hint: `The ${Math.round(timeoutMs / 1000)} s evaluation ended. Background swarm runs continue in BSH. Call ${toolNames.wait} with the saved batchId or runId. A fresh REPL is ready for the next ${toolNames.js} call.`,
          },
          notes: [],
        };
      }
      // Drain any pending notes so a failed call does not leak stale notes into an unrelated later call.
      tracker.drain_notes();
      throw error;
    }
  }

  const evaluate_with_notes = (code: string): Promise<SwarmReplEvaluation> => {
    const next = tail.then(() => evaluate_internal(code));
    tail = next.then(
      () => {},
      () => {},
    );
    return next;
  };

  return {
    evaluate_with_notes,
    async evaluate(code: string): Promise<unknown> {
      const { value } = await evaluate_with_notes(code);
      return value;
    },
    close(): void {
      if (closed) return;
      closed = true;
      current?.stop();
      void tail.then(() => current?.dispose());
    },
    is_closed(): boolean {
      return closed;
    },
  };
}
