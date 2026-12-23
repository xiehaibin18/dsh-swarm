import { describe, expect, test } from "bun:test";
import type { IncomingMessage, ServerResponse } from "node:http";
import { Readable } from "node:stream";
import {
  ADMIN_CANCEL_PATH,
  ADMIN_DISPOSE_PATH,
  ADMIN_LANES_PATH,
  ADMIN_STATUS_PATH,
  register_admin_routes,
} from "../src/admin-routes.ts";
import type {
  HostAgent,
  HostAgentContext,
  HostContext,
  HostPeer,
  HostWebServer,
  HostWebServerRoute,
} from "../src/host-types.ts";
import { LaneScheduler } from "../src/lanes.ts";
import { SwarmManager } from "../src/runner.ts";

function create_mock_req(method: string, body?: unknown): IncomingMessage {
  const payload = body === undefined ? "" : JSON.stringify(body);
  const stream = Readable.from(payload ? [Buffer.from(payload, "utf8")] : []);
  return Object.assign(stream, { method }) as unknown as IncomingMessage;
}

function create_mock_res() {
  const headers = new Map<string, string>();
  let statusCode = 200;
  let ended = false;
  let bodyText = "";

  const res = {
    get statusCode() {
      return statusCode;
    },
    set statusCode(code: number) {
      statusCode = code;
    },
    get writableEnded() {
      return ended;
    },
    destroyed: false,
    setHeader(name: string, value: string) {
      headers.set(name.toLowerCase(), String(value));
    },
    end(chunk?: string | Buffer) {
      if (chunk !== undefined) bodyText += chunk.toString();
      ended = true;
    },
  } as unknown as ServerResponse;

  return {
    res,
    result() {
      return {
        status: statusCode,
        headers,
        json: bodyText ? JSON.parse(bodyText) : null,
      };
    },
  };
}

function create_minimal_host() {
  let activeCancels = 0;
  let disposedCount = 0;
  const ctx: HostContext = {
    llm: {
      listProviders: () => [{ id: "opencode-go-live", displayName: "OC Go" }],
      listModels: async () => [{ id: "deepseek-v4.1-flash" }],
    },
    agents: {
      async create(options) {
        const controller = new AbortController();
        const idle = Promise.withResolvers<void>();
        const agentCtx: HostAgentContext = {
          tools: {
            register: () => () => {},
            restrict: () => () => {},
            guard: () => () => {},
            getAll: () => [],
          },
          systemPrompt: { section: () => () => {}, suppressRuntimeContext: () => () => {} },
          get: () => undefined,
          on: () => () => {},
        };
        const agent: HostAgent = {
          id: options.sessionId,
          ctx: agentCtx,
          options: options.agentOptions ?? {},
          status: "running",
          session: {
            id: options.sessionId,
            header: { version: 4, id: options.sessionId, createdAt: Date.now(), isSeeded: false },
            append: () => {},
          },
          followup() {},
          steer() {},
          cancel() {
            activeCancels += 1;
            controller.abort();
            idle.resolve();
          },
          whenIdle: () => idle.promise,
        };
        if (options.setup) await options.setup(agentCtx, agent);
        return {
          agent,
          async dispose() {
            disposedCount += 1;
            idle.resolve();
          },
        };
      },
    },
    get: () => undefined,
    effect: () => () => {},
    on: () => () => {},
  };

  return {
    ctx,
    counts: () => ({ activeCancels, disposedCount }),
  };
}

describe("Observatory hot lanes and admin routes", () => {
  test("LaneScheduler.update_limits wakes queued waiters immediately when limit increases", async () => {
    const scheduler = new LaneScheduler({ search: 1 });
    const firstGate = Promise.withResolvers<void>();
    const secondStarted = Promise.withResolvers<void>();

    const first = scheduler.run_in_lane("search", async () => {
      await firstGate.promise;
    });
    const second = scheduler.run_in_lane("search", async () => {
      secondStarted.resolve();
    });

    expect(scheduler.stats().search).toEqual({ limit: 1, active: 1, queued: 1 });

    // Hot-increasing search limit from 1 -> 2 must immediately admit the queued waiter.
    const updated = scheduler.update_limits({ search: 2 });
    expect(updated.search).toEqual({ limit: 2, active: 2, queued: 0 });
    await secondStarted.promise;
    await second;

    firstGate.resolve();
    await first;
    expect(scheduler.stats().search).toEqual({ limit: 2, active: 0, queued: 0 });
  });

  test("register_admin_routes enforces owner-only auth and handles status, lanes, cancel, dispose, and teardown", async () => {
    const routes = new Map<string, HostWebServerRoute>();
    const webServer: HostWebServer = {
      register(route) {
        routes.set(route.path, route);
        return () => {
          routes.delete(route.path);
        };
      },
    };

    const { ctx, counts } = create_minimal_host();
    const manager = new SwarmManager(ctx, { socketPath: "/tmp/test-observatory.sock" });
    manager.set_listening(true);
    const unregister = register_admin_routes(webServer, manager);

    const owner: HostPeer = { id: "owner-1", principal: { kind: "owner" } };
    const guest: HostPeer = { id: "guest-1", principal: { kind: "guest" } };

    // 1. Non-owner rejected with 403
    {
      const mock = create_mock_res();
      await routes.get(ADMIN_STATUS_PATH)!.handler(create_mock_req("GET"), mock.res, guest);
      expect(mock.result().status).toBe(403);
    }

    // 2. Method enforcement
    {
      const mock = create_mock_res();
      await routes.get(ADMIN_STATUS_PATH)!.handler(create_mock_req("POST"), mock.res, owner);
      expect(mock.result().status).toBe(405);
    }

    // 3. Status snapshot returns listening + lanes + totals
    await manager.create_run({
      provider: "opencode-go-live",
      model: "deepseek-v4.1-flash",
      prompt: "active task",
      profile: "none",
      maxSteps: 4,
      timeoutMs: 30_000,
      ephemeral: false,
      visible: false,
    });

    {
      const mock = create_mock_res();
      await routes.get(ADMIN_STATUS_PATH)!.handler(create_mock_req("GET"), mock.res, owner);
      const res = mock.result();
      expect(res.status).toBe(200);
      expect(res.json.listening).toBe(true);
      expect(res.json.socketPath).toBe("/tmp/test-observatory.sock");
      expect(res.json.standaloneRuns.length).toBe(1);
      expect(res.json.totals).toEqual({ inputTokens: 0, outputTokens: 0, totalTokens: 0 });
    }

    // 4. Hot-update lanes (valid + out-of-range validation)
    {
      const ok = create_mock_res();
      await routes.get(ADMIN_LANES_PATH)!.handler(create_mock_req("POST", { search: 4, llm: 12 }), ok.res, owner);
      expect(ok.result().status).toBe(200);
      expect(ok.result().json.lanes.search.limit).toBe(4);
      expect(ok.result().json.lanes.llm.limit).toBe(12);

      const bad = create_mock_res();
      await routes.get(ADMIN_LANES_PATH)!.handler(create_mock_req("POST", { search: 99 }), bad.res, owner);
      expect(bad.result().status).toBe(400);
    }

    // 5. Emergency cancel all & dispose all
    {
      const cancelRes = create_mock_res();
      await routes.get(ADMIN_CANCEL_PATH)!.handler(create_mock_req("POST", { all: true }), cancelRes.res, owner);
      expect(cancelRes.result().status).toBe(200);
      expect(cancelRes.result().json.cancelledRunIds.length).toBe(1);

      const disposeRes = create_mock_res();
      await routes.get(ADMIN_DISPOSE_PATH)!.handler(create_mock_req("POST", { all: true }), disposeRes.res, owner);
      expect(disposeRes.result().status).toBe(200);
      expect(disposeRes.result().json.disposedRunIds.length).toBe(1);
      expect(counts().disposedCount).toBeGreaterThanOrEqual(1);
    }

    // 6. Disposer unregisters all 4 routes
    expect(routes.size).toBe(4);
    unregister();
    expect(routes.size).toBe(0);
    await manager.shutdown();
  });
});
