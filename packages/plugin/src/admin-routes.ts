import { existsSync } from "node:fs";
import type { IncomingMessage, ServerResponse } from "node:http";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { z, ZodError } from "zod";
import { error_message } from "@herbin/dsh-swarm-protocol";
import type { HostPeer, HostWebServer } from "./host-types.ts";
import { SwarmHttpError, type SwarmManager } from "./runner.ts";

export const ADMIN_STATUS_PATH = "/api/dsh-swarm/admin/status";
export const ADMIN_LANES_PATH = "/api/dsh-swarm/admin/lanes";
export const ADMIN_CANCEL_PATH = "/api/dsh-swarm/admin/cancel";
export const ADMIN_DISPOSE_PATH = "/api/dsh-swarm/admin/dispose";
export const ADMIN_CLEAR_HISTORY_PATH = "/api/dsh-swarm/admin/clear-history";

const MAX_BODY_BYTES = 64 * 1024;

/**
 * Resolve the sibling MCP stdio entry point relative to this module at runtime.
 * Returns undefined when the plugin is deployed without the monorepo's
 * `packages/mcp` checkout, so the dashboard can fall back to a neutral
 * placeholder instead of embedding a machine-specific path.
 */
export function resolve_mcp_entry_path(): string | undefined {
  try {
    const here = dirname(fileURLToPath(import.meta.url));
    const candidate = resolve(here, "../../mcp/src/index.ts");
    return existsSync(candidate) ? candidate : undefined;
  } catch {
    return undefined;
  }
}

const lane_limit_schema = z.number().int().min(1).max(64).optional();

const lanes_input_schema = z.object({
  llm: lane_limit_schema,
  "io-light": lane_limit_schema,
  search: lane_limit_schema,
  "exec-heavy": lane_limit_schema,
});

const cancel_input_schema = z.object({
  runId: z.string().min(1).optional(),
  batchId: z.string().min(1).optional(),
  all: z.boolean().optional(),
  reason: z.string().optional(),
});

const dispose_input_schema = z.object({
  runId: z.string().min(1).optional(),
  batchId: z.string().min(1).optional(),
  all: z.boolean().optional(),
});

export function send_json(res: ServerResponse, status: number, payload: unknown): void {
  if (res.writableEnded || res.destroyed) return;
  const body = JSON.stringify(payload);
  res.statusCode = status;
  res.setHeader("content-type", "application/json; charset=utf-8");
  res.setHeader("cache-control", "no-store");
  res.setHeader("content-length", String(Buffer.byteLength(body)));
  res.end(body);
}

export function assert_owner(res: ServerResponse, peer: HostPeer | undefined): boolean {
  if (peer?.principal?.kind === "owner") return true;
  send_json(res, 403, {
    code: "forbidden",
    message: "Admin routes are restricted to owner sessions.",
  });
  return false;
}

export async function read_node_json(req: IncomingMessage): Promise<unknown> {
  const chunks: Buffer[] = [];
  let size = 0;

  for await (const chunk of req) {
    const buffer = typeof chunk === "string" ? Buffer.from(chunk, "utf8") : (chunk as Buffer);
    size += buffer.length;
    if (size > MAX_BODY_BYTES) {
      throw new SwarmHttpError(413, "body_too_large", "Request body exceeds 64 KiB.");
    }
    chunks.push(buffer);
  }

  const text = Buffer.concat(chunks).toString("utf8").trim();
  if (!text) return {};

  try {
    return JSON.parse(text);
  } catch {
    throw new SwarmHttpError(400, "invalid_json", "Request body must be valid JSON.");
  }
}

function send_error(res: ServerResponse, error: unknown): void {
  if (error instanceof SwarmHttpError) {
    send_json(res, error.status, { code: error.code, message: error.message });
    return;
  }
  if (error instanceof ZodError) {
    const detail = error.issues
      .map((issue) => {
        const path = issue.path.map((segment) => String(segment)).join(".");
        return path ? `${path}: ${issue.message}` : issue.message;
      })
      .join("; ");
    send_json(res, 400, {
      code: "invalid_request",
      message: detail || error_message(error),
    });
    return;
  }
  send_json(res, 500, { code: "internal_error", message: error_message(error) });
}

type AdminHandler = (req: IncomingMessage, res: ServerResponse, peer?: HostPeer) => void | Promise<void>;

export function register_admin_routes(webServer: HostWebServer, manager: SwarmManager): () => void {
  const disposers: Array<() => void> = [];

  const route = (path: string, handler: AdminHandler): void => {
    disposers.push(
      webServer.register({
        kind: "exact",
        path,
        auth: "required",
        handler: async (req, res, peer) => {
          try {
            await handler(req, res, peer);
          } catch (error) {
            send_error(res, error);
          }
        },
      }),
    );
  };

  route(ADMIN_STATUS_PATH, (req, res, peer) => {
    if (!assert_owner(res, peer)) return;
    if ((req.method ?? "GET").toUpperCase() !== "GET") {
      send_json(res, 405, { code: "method_not_allowed", message: "Use GET for the admin status route." });
      return;
    }
    const mcpEntryPath = resolve_mcp_entry_path();
    send_json(res, 200, {
      ...manager.get_observatory_snapshot(),
      ...(mcpEntryPath !== undefined ? { mcpEntryPath } : {}),
    });
  });

  route(ADMIN_LANES_PATH, async (req, res, peer) => {
    if (!assert_owner(res, peer)) return;
    if ((req.method ?? "GET").toUpperCase() !== "POST") {
      send_json(res, 405, { code: "method_not_allowed", message: "Use POST for the admin lanes route." });
      return;
    }
    const input = lanes_input_schema.parse(await read_node_json(req));
    send_json(res, 200, { lanes: manager.update_lane_limits(input) });
  });

  route(ADMIN_CANCEL_PATH, async (req, res, peer) => {
    if (!assert_owner(res, peer)) return;
    if ((req.method ?? "GET").toUpperCase() !== "POST") {
      send_json(res, 405, { code: "method_not_allowed", message: "Use POST for the admin cancel route." });
      return;
    }
    const input = cancel_input_schema.parse(await read_node_json(req));
    const result = input.all
      ? await manager.cancel_all(input.reason)
      : await manager.cancel({ runId: input.runId, batchId: input.batchId, reason: input.reason });
    send_json(res, 200, result);
  });

  route(ADMIN_DISPOSE_PATH, async (req, res, peer) => {
    if (!assert_owner(res, peer)) return;
    if ((req.method ?? "GET").toUpperCase() !== "POST") {
      send_json(res, 405, { code: "method_not_allowed", message: "Use POST for the admin dispose route." });
      return;
    }
    const input = dispose_input_schema.parse(await read_node_json(req));
    const result = input.all
      ? await manager.dispose_all()
      : await manager.dispose({ runId: input.runId, batchId: input.batchId });
    send_json(res, 200, result);
  });

  route(ADMIN_CLEAR_HISTORY_PATH, (req, res, peer) => {
    if (!assert_owner(res, peer)) return;
    if ((req.method ?? "GET").toUpperCase() !== "POST") {
      send_json(res, 405, { code: "method_not_allowed", message: "Use POST for the admin clear-history route." });
      return;
    }
    const result = manager.clear_disposed_history();
    send_json(res, 200, { ok: true, ...result });
  });

  return () => {
    for (const dispose of disposers) {
      try {
        dispose();
      } catch {
        // Best-effort unregister during teardown.
      }
    }
  };
}
