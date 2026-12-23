import type { SwarmClient } from "./client.ts";
import {
  create_quickjs_engine_factory,
  ReplTimeoutError,
  type ReplEngine,
  type ReplEngineFactory,
} from "./repl-engine.ts";

const DEFAULT_EVALUATION_TIMEOUT_MS = 45_000;

export interface SwarmReplOptions {
  readonly timeoutMs?: number;
  readonly engineFactory?: ReplEngineFactory;
}

export async function open_swarm_repl(client: SwarmClient, options: SwarmReplOptions = {}) {
  const timeoutMs = options.timeoutMs ?? DEFAULT_EVALUATION_TIMEOUT_MS;
  const factory = options.engineFactory ?? (await create_quickjs_engine_factory());
  const dispatch = (method: Parameters<SwarmClient["call_method"]>[0], args: unknown[]) =>
    client.call_method(method, args);

  let current: ReplEngine | undefined;
  let closed = false;
  let tail = Promise.resolve();

  async function evaluate_internal(code: string): Promise<unknown> {
    if (!closed && !current) {
      current = await factory.create(dispatch);
    }
    if (closed || !current) {
      throw new Error("REPL closed.");
    }
    try {
      return await current.evaluate(code, timeoutMs);
    } catch (error) {
      if (error instanceof ReplTimeoutError) {
        current.dispose();
        current = undefined;
        return {
          event: "evaluationTimeout",
          completed: false,
          bindingsReset: true,
          hint: "The 45 s evaluation ended. Background swarm runs continue in BSH. Call wait_for_event with the saved batchId or runId. A fresh REPL is ready for the next js call.",
        };
      }
      throw error;
    }
  }

  return {
    evaluate(code: string): Promise<unknown> {
      const next = tail.then(() => evaluate_internal(code));
      tail = next.then(
        () => {},
        () => {},
      );
      return next;
    },
    close(): void {
      if (closed) return;
      closed = true;
      current?.stop();
      void tail.then(() => current?.dispose());
    },
  };
}
