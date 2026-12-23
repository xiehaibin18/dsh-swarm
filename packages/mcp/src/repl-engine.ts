import { error_message, repl_method_name, repl_methods, type ReplMethod } from "@herbin/dsh-swarm-protocol";
import { EvalFlags, QuickJS } from "quickjs-wasi";
import { z } from "zod";

export class ReplTimeoutError extends Error {
  constructor() {
    super("REPL evaluation timed out.");
    this.name = "ReplTimeoutError";
  }
}

export type ReplDispatch = (method: ReplMethod, args: unknown[]) => Promise<unknown>;

/**
 * Engine-agnostic boundary for the MCP JS REPL.
 * Currently backed by quickjs-wasi; intentionally thin so alternative engines
 * (such as jillclimb) can drop in without touching MCP protocol or client code.
 */
export interface ReplEngine {
  evaluate(code: string, timeoutMs: number): Promise<unknown>;
  stop(): void;
  dispose(): void;
}

export interface ReplEngineFactory {
  create(dispatch: ReplDispatch): Promise<ReplEngine>;
}

export async function create_quickjs_engine_factory(memoryLimitBytes = 48 * 1024 * 1024): Promise<ReplEngineFactory> {
  const wasm = await Bun.file(new URL(import.meta.resolve("quickjs-wasi/quickjs.wasm"))).arrayBuffer();

  return {
    async create(dispatch: ReplDispatch): Promise<ReplEngine> {
      let deadline = Infinity;
      let closed = false;
      const deadline_reached = () => performance.now() >= deadline;

      const vm = await QuickJS.create({
        wasm,
        memoryLimit: memoryLimitBytes,
        interruptHandler: deadline_reached,
      });

      let reject_cell: ((error: Error) => void) | undefined;
      function pump(): void {
        if (closed) return;
        try {
          vm.executePendingJobs();
        } catch (error) {
          reject_cell?.(new Error(error_message(error)));
        }
      }

      using bridge = vm.newFunction("dispatch", (name, encoded) => {
        if (closed) throw Error("REPL closed.");
        const method = repl_method_name.parse(name?.toString());
        const input = z.array(z.unknown()).parse(JSON.parse(encoded.toString()));
        const deferred = vm.newPromise();
        void dispatch(method, input).then(
          (result) => {
            if (closed) return;
            using value = vm.newString(JSON.stringify(result));
            deferred.resolve(value);
          },
          (error) => {
            if (closed) return;
            using reason = vm.newError(new Error(error_message(error)));
            deferred.reject(reason);
          },
        ).then(pump, (error) => reject_cell?.(new Error(error_message(error))));
        return deferred.handle;
      });

      vm.setProp(vm.global, "__dispatch", bridge);
      vm.evalCode(
        `globalThis.swarm = ((dispatch) => Object.freeze(Object.fromEntries(
          ${JSON.stringify(repl_methods)}.map(name => [name, async (...args) => JSON.parse(await dispatch(name, JSON.stringify(args)))])
        )))(__dispatch); delete globalThis.__dispatch;`,
      ).dispose();

      return {
        async evaluate(code: string, timeoutMs: number): Promise<unknown> {
          deadline = performance.now() + timeoutMs;
          const stop = Promise.withResolvers<never>();
          reject_cell = stop.reject;
          const timer = setTimeout(() => stop.reject(new ReplTimeoutError()), timeoutMs);
          try {
            using pending = vm.evalCode(code, "<dsh-swarm-repl>", EvalFlags.ASYNC);
            const done = vm.resolvePromise(pending);
            pump();
            const result = await Promise.race([done, stop.promise]);
            if ("error" in result) throw Error(result.error.consume((h) => h.toString()));
            const value = result.value.consume((wrapper) => wrapper.getProp("value").consume((v) => vm.dump(v)));
            if (deadline_reached()) throw new ReplTimeoutError();
            return value;
          } catch (error) {
            if (deadline_reached()) throw new ReplTimeoutError();
            throw error;
          } finally {
            clearTimeout(timer);
            reject_cell = undefined;
            deadline = performance.now() + 100;
          }
        },
        stop() {
          closed = true;
          reject_cell?.(new Error("REPL closed."));
        },
        dispose() {
          closed = true;
          vm.dispose();
        },
      };
    },
  };
}
