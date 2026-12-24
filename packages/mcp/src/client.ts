import { homedir } from "node:os";
import { join } from "node:path";
import {
  batch_snapshot_schema,
  DEFAULT_SOCKET_RELATIVE_PATH,
  health_response_schema,
  repl_args,
  repl_help,
  repl_methods,
  run_snapshot_schema,
  wait_input,
  wait_response_schema,
  type BatchSnapshot,
  type HealthResponse,
  type ReplMethod,
  type RunSnapshot,
  type WaitInput,
  type WaitResponse,
} from "@herbin/dsh-swarm-protocol";

export interface SwarmClientOptions {
  readonly socketPath?: string;
}

const SYNC_RUN_WAIT_MS = 35_000;

export class SwarmClient {
  readonly socketPath: string;

  constructor(options: SwarmClientOptions = {}) {
    this.socketPath =
      options.socketPath ||
      process.env.DSH_SWARM_SOCKET ||
      join(homedir(), DEFAULT_SOCKET_RELATIVE_PATH);
  }

  private async request<T>(
    method: "GET" | "POST",
    path: string,
    body?: unknown,
    signal?: AbortSignal,
  ): Promise<T> {
    const res = await fetch(`http://dsh-swarm-local${path}`, {
      unix: this.socketPath,
      method,
      headers: {
        ...(body !== undefined ? { "content-type": "application/json" } : {}),
      },
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
      signal,
    } as RequestInit & { unix: string });

    const text = await res.text();
    let parsed: unknown = {};
    if (text.trim()) {
      try {
        parsed = JSON.parse(text);
      } catch {
        parsed = { message: text };
      }
    }

    if (!res.ok) {
      const errObj = parsed as { code?: string; message?: string };
      const code = errObj.code ? `[${errObj.code}] ` : "";
      throw new Error(`${code}${errObj.message || `Swarm bridge request failed with HTTP ${res.status}`}`);
    }
    return parsed as T;
  }

  async health(signal?: AbortSignal): Promise<HealthResponse> {
    return health_response_schema.parse(await this.request("GET", "/v1/health", undefined, signal));
  }

  async models(signal?: AbortSignal): Promise<unknown> {
    return this.request("GET", "/v1/models", undefined, signal);
  }

  async wait_for_event(input: WaitInput, signal?: AbortSignal): Promise<WaitResponse> {
    const parsed = wait_input.parse(input);
    const data = await this.request<unknown>("POST", "/v1/wait", parsed, signal);
    return wait_response_schema.parse(data);
  }

  async call_method(method: ReplMethod, supplied: unknown[]): Promise<unknown> {
    switch (method) {
      case "help": {
        const [name] = repl_args.help.parse(supplied);
        return name ? repl_help[name] : { methods: repl_methods, usage: "await swarm.help('batch')" };
      }
      case "health": {
        repl_args.health.parse(supplied);
        return this.health();
      }
      case "models": {
        repl_args.models.parse(supplied);
        return this.models();
      }
      case "spawn": {
        const [input] = repl_args.spawn.parse(supplied);
        return run_snapshot_schema.parse(await this.request("POST", "/v1/runs", input));
      }
      case "run": {
        const [input] = repl_args.run.parse(supplied);
        const created = run_snapshot_schema.parse(await this.request("POST", "/v1/runs", input));
        const waitMs = Math.min(input.timeoutMs ?? SYNC_RUN_WAIT_MS, SYNC_RUN_WAIT_MS);
        const waited = await this.wait_for_event({
          ids: [created.runId],
          mode: "all",
          timeoutMs: waitMs,
        });
        return waited.runs[0] ?? created;
      }
      case "batch": {
        const parsed = repl_args.batch.parse(supplied);
        const [tasks, opts] = parsed;
        const body = {
          tasks,
          ...(opts?.concurrency !== undefined ? { concurrency: opts.concurrency } : {}),
          ...(opts?.label !== undefined ? { label: opts.label } : {}),
        };
        return batch_snapshot_schema.parse(await this.request("POST", "/v1/batches", body));
      }
      case "wait": {
        const [input] = repl_args.wait.parse(supplied);
        return this.wait_for_event({
          ...input,
          timeoutMs: Math.min(input.timeoutMs, SYNC_RUN_WAIT_MS),
        });
      }
      case "result": {
        const [runId] = repl_args.result.parse(supplied);
        return run_snapshot_schema.parse(
          await this.request<RunSnapshot>("GET", `/v1/runs/${encodeURIComponent(runId)}`),
        );
      }
      case "results": {
        const [batchId] = repl_args.results.parse(supplied);
        return batch_snapshot_schema.parse(
          await this.request<BatchSnapshot>("GET", `/v1/batches/${encodeURIComponent(batchId)}`),
        );
      }
      case "send": {
        const parsed = repl_args.send.parse(supplied);
        const [runId, prompt, opts] = parsed;
        return run_snapshot_schema.parse(
          await this.request("POST", `/v1/runs/${encodeURIComponent(runId)}/send`, {
            prompt,
            ...(opts?.mode !== undefined ? { mode: opts.mode } : {}),
          }),
        );
      }
      case "cancel": {
        const parsed = repl_args.cancel.parse(supplied);
        const [id, reason] = parsed;
        const target = id.startsWith("batch_") ? { batchId: id } : { runId: id };
        return this.request("POST", "/v1/cancel", {
          ...target,
          ...(reason !== undefined ? { reason } : {}),
        });
      }
      case "dispose": {
        const [id] = repl_args.dispose.parse(supplied);
        const target = id.startsWith("batch_") ? { batchId: id } : { runId: id };
        return this.request("POST", "/v1/dispose", target);
      }
    }
  }
}
