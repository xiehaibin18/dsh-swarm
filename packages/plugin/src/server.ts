import { chmodSync, existsSync, mkdirSync, unlinkSync } from "node:fs";
import { dirname } from "node:path";
import {
  cancel_input,
  create_batch_input,
  create_run_input,
  dispose_input,
  error_message,
  send_run_input,
  wait_input,
} from "@herbin/dsh-swarm-protocol";
import { ZodError } from "zod";
import { SwarmHttpError, type SwarmManager } from "./runner.ts";

function json_response(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      "content-type": "application/json; charset=utf-8",
      "cache-control": "no-store",
    },
  });
}

async function read_json_body(req: Request): Promise<unknown> {
  const text = await req.text();
  if (!text.trim()) return {};
  try {
    return JSON.parse(text);
  } catch {
    throw new SwarmHttpError(400, "invalid_json", "Request body must be valid JSON.");
  }
}

export interface SwarmUdsServerHandle {
  readonly socketPath: string;
  close(): void;
}

export function start_swarm_uds_server(
  socketPath: string,
  manager: SwarmManager,
): SwarmUdsServerHandle {
  mkdirSync(dirname(socketPath), { recursive: true, mode: 0o700 });
  if (existsSync(socketPath)) {
    try {
      unlinkSync(socketPath);
    } catch {
      // Best-effort cleanup of stale socket file before binding.
    }
  }

  const server = Bun.serve({
    unix: socketPath,
    async fetch(req, srv) {
      const url = new URL(req.url);
      const path = url.pathname;
      const method = req.method;

      try {
        if (method === "GET" && path === "/v1/health") {
          return json_response(200, await manager.get_health());
        }
        if (method === "GET" && path === "/v1/models") {
          return json_response(200, await manager.list_models());
        }
        if (method === "POST" && path === "/v1/runs") {
          const input = create_run_input.parse(await read_json_body(req));
          return json_response(201, await manager.create_run(input));
        }
        if (method === "POST" && path === "/v1/batches") {
          const input = create_batch_input.parse(await read_json_body(req));
          return json_response(201, await manager.create_batch(input));
        }
        if (method === "POST" && path === "/v1/wait") {
          // Disable Bun's 10 s idle timeout so long-polling waits (up to 30 min) stay open.
          srv.timeout(req, 0);
          const input = wait_input.parse(await read_json_body(req));
          return json_response(200, await manager.wait(input, req.signal));
        }
        if (method === "POST" && path === "/v1/cancel") {
          const input = cancel_input.parse(await read_json_body(req));
          return json_response(200, await manager.cancel(input));
        }
        if (method === "POST" && path === "/v1/dispose") {
          const input = dispose_input.parse(await read_json_body(req));
          return json_response(200, await manager.dispose(input));
        }

        const runSendMatch = /^\/v1\/runs\/([^/]+)\/send$/.exec(path);
        if (runSendMatch && method === "POST") {
          const runId = decodeURIComponent(runSendMatch[1]!);
          const input = send_run_input.parse(await read_json_body(req));
          return json_response(200, await manager.send_to_run(runId, input.prompt, input.mode));
        }

        const runGetMatch = /^\/v1\/runs\/([^/]+)$/.exec(path);
        if (runGetMatch && method === "GET") {
          const runId = decodeURIComponent(runGetMatch[1]!);
          return json_response(200, manager.get_run_snapshot(runId));
        }

        const batchGetMatch = /^\/v1\/batches\/([^/]+)$/.exec(path);
        if (batchGetMatch && method === "GET") {
          const batchId = decodeURIComponent(batchGetMatch[1]!);
          return json_response(200, manager.get_batch_snapshot(batchId));
        }

        return json_response(404, { code: "not_found", message: `Unknown route: ${method} ${path}` });
      } catch (error) {
        if (error instanceof SwarmHttpError) {
          return json_response(error.status, { code: error.code, message: error.message });
        }
        if (error instanceof ZodError) {
          return json_response(400, { code: "invalid_request", message: error.message, issues: error.issues });
        }
        return json_response(500, { code: "internal_error", message: error_message(error) });
      }
    },
  });

  chmodSync(socketPath, 0o600);

  return {
    socketPath,
    close() {
      server.stop(true);
      if (existsSync(socketPath)) {
        try {
          unlinkSync(socketPath);
        } catch {
          // Ignore race during shutdown cleanup.
        }
      }
    },
  };
}
