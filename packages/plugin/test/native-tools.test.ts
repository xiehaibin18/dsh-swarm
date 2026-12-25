import { afterEach, describe, expect, test } from "bun:test";
import {
  health_response_schema,
  MCP_SWARM_TOOL_NAMES,
  NATIVE_SWARM_TOOL_NAMES,
} from "@herbin/dsh-swarm-protocol";
import { open_swarm_repl } from "@herbin/dsh-swarm-repl";
import type {
  HostAgent,
  HostAgentContext,
  HostAgentHandle,
  HostContext,
  HostCreateAgentFromDataOptions,
  HostCreateAgentOptions,
  HostSessionData,
  HostToolDefinition,
  HostToolRunContext,
  HostUserMessage,
} from "../src/host-types.ts";
import { register_native_swarm_tools } from "../src/native-tools.ts";
import { SwarmManager } from "../src/runner.ts";

const BSH_ALLOWED_SCHEMA_KEYS = new Set([
  "type",
  "oneOf",
  "properties",
  "required",
  "additionalProperties",
  "items",
  "enum",
  "const",
  "description",
  "title",
  "default",
  "examples",
]);

function assert_bsh_supported_json_schema(node: unknown, path = "$"): void {
  expect(node).toBeDefined();
  expect(typeof node).toBe("object");
  expect(node).not.toBeNull();
  const rec = node as Record<string, unknown>;
  for (const key of Object.keys(rec)) {
    if (!BSH_ALLOWED_SCHEMA_KEYS.has(key)) {
      throw new Error(`Unsupported BSH JSON Schema keyword "${key}" at ${path}`);
    }
  }
  if (rec.properties && typeof rec.properties === "object") {
    for (const [prop, child] of Object.entries(rec.properties as Record<string, unknown>)) {
      assert_bsh_supported_json_schema(child, `${path}.properties.${prop}`);
    }
  }
  if (rec.items !== undefined) {
    assert_bsh_supported_json_schema(rec.items, `${path}.items`);
  }
  if (Array.isArray(rec.oneOf)) {
    for (let i = 0; i < rec.oneOf.length; i++) {
      assert_bsh_supported_json_schema(rec.oneOf[i], `${path}.oneOf[${i}]`);
    }
  }
}

function assert_no_undefined_values(value: unknown, path = "$"): void {
  if (value === undefined) {
    throw new Error(`Found non-lossless undefined at ${path}`);
  }
  if (Array.isArray(value)) {
    for (let i = 0; i < value.length; i++) {
      assert_no_undefined_values(value[i], `${path}[${i}]`);
    }
    return;
  }
  if (value && typeof value === "object") {
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      assert_no_undefined_values(v, `${path}.${k}`);
    }
  }
}

function make_mock_host(options: { delayMs?: number } = {}) {
  const registeredTools = new Map<string, HostToolDefinition>();
  const hostListeners = new Map<string, Set<(...args: any[]) => any>>();
  const createdOptions: Array<{ sessionId: string; cwd?: string }> = [];
  const delayMs = options.delayMs ?? 15;

  const emit_host = (event: string, ...args: unknown[]) => {
    for (const fn of hostListeners.get(event) ?? []) {
      fn(...args);
    }
  };

  const create_agent_handle = async (
    sessionId: string,
    cwd: string | undefined,
    setup: HostCreateAgentOptions["setup"],
    agentOptions: HostCreateAgentOptions["agentOptions"],
  ): Promise<HostAgentHandle> => {
    createdOptions.push({ sessionId, cwd });
    const listeners = new Map<string, Array<(...args: any[]) => any>>();
    const emit = (event: string, ...args: unknown[]) => {
      for (const fn of listeners.get(event) ?? []) {
        fn(...args);
      }
    };

    const agentCtx: HostAgentContext = {
      tools: {
        register: () => () => {},
        restrict: () => () => {},
        guard: () => () => {},
        getAll: () => [{ name: "read" }, { name: "grep" }, { name: "glob" }, { name: "edit" }, { name: "bash" }],
      },
      systemPrompt: {
        section: () => () => {},
        suppressRuntimeContext: () => () => {},
        getSectionOrder: () => 9500,
      },
      get: () => undefined,
      on(event, listener) {
        const list = listeners.get(event) ?? [];
        list.push(listener);
        listeners.set(event, list);
        return () => {
          const cur = listeners.get(event);
          if (!cur) return;
          const idx = cur.indexOf(listener);
          if (idx >= 0) cur.splice(idx, 1);
        };
      },
    };

    let status: "idle" | "running" = "idle";
    let idleResolvers: Array<() => void> = [];
    let cancelled = false;

    const agent: HostAgent = {
      id: sessionId,
      session: {
        id: sessionId,
        header: {
          version: 4,
          id: sessionId,
          createdAt: Date.now(),
          cwd,
          isSeeded: false,
          origin: "side",
        },
        append: () => undefined,
      },
      ctx: agentCtx,
      get status() {
        return status;
      },
      options: agentOptions ?? {},
      followup(message: HostUserMessage) {
        status = "running";
        cancelled = false;
        const prompt = message.content.map((b) => b.text ?? "").join("");
        void (async () => {
          emit("agent/step-start", { agent, step: 0 });
          await new Promise((r) => setTimeout(r, delayMs));
          if (!cancelled) {
            emit("session/event", agent.session, {
              type: "assistant/message",
              seq: 1,
              time: Date.now(),
              data: {
                message: {
                  role: "assistant",
                  content: [{ type: "text", text: `reply:${prompt}` }],
                },
                usage: { inputTokens: 10, outputTokens: 5, totalTokens: 15 },
              },
            });
            emit("session/event", agent.session, {
              type: "turn/end",
              seq: 2,
              time: Date.now(),
              data: { reason: { kind: "completed" } },
            });
          }
          status = "idle";
          for (const resolve of idleResolvers.splice(0)) resolve();
        })();
      },
      steer(message: HostUserMessage) {
        agent.followup(message);
      },
      cancel() {
        cancelled = true;
        status = "idle";
        for (const resolve of idleResolvers.splice(0)) resolve();
      },
      whenIdle() {
        if (status === "idle") return Promise.resolve();
        return new Promise<void>((resolve) => idleResolvers.push(resolve));
      },
    };

    if (setup) await setup(agentCtx, agent);

    return {
      agent,
      async dispose() {
        agent.cancel({ kind: "disposed" });
      },
    };
  };

  const ctx: HostContext = {
    agents: {
      create(opts: HostCreateAgentOptions) {
        return create_agent_handle(opts.sessionId, opts.meta?.cwd, opts.setup, opts.agentOptions);
      },
      createFromData(data: HostSessionData, opts: HostCreateAgentFromDataOptions) {
        return create_agent_handle(data.header.id, data.header.cwd, opts.setup, opts.agentOptions);
      },
    },
    llm: {
      listProviders: () => [{ id: "deepseek-account", displayName: "DeepSeek" }],
      listModels: async () => [{ id: "deepseek-flash", name: "DeepSeek Flash" }],
    },
    tools: {
      register(tool: HostToolDefinition) {
        registeredTools.set(tool.name, tool);
        return () => {
          registeredTools.delete(tool.name);
        };
      },
      restrict: () => () => {},
      guard: () => () => {},
    },
    get: () => undefined,
    effect: (cb) => {
      const cleanup = cb();
      return () => {
        if (typeof cleanup === "function") void cleanup();
      };
    },
    on(event, listener) {
      let set = hostListeners.get(event);
      if (!set) {
        set = new Set();
        hostListeners.set(event, set);
      }
      set.add(listener);
      return () => {
        set?.delete(listener);
      };
    },
  };

  return { ctx, registeredTools, createdOptions, emit_host };
}

function make_exec(
  name: string,
  sessionId: string,
  options: { cwd?: string; signal?: AbortSignal } = {},
): HostToolRunContext {
  const signal = options.signal ?? new AbortController().signal;
  return {
    name,
    signal,
    concludeTurn() {},
    agent: {
      id: sessionId,
      session: {
        id: sessionId,
        header: {
          version: 4,
          id: sessionId,
          createdAt: Date.now(),
          cwd: options.cwd,
          isSeeded: false,
        },
        append: () => undefined,
      },
      ctx: {} as HostAgentContext,
      status: "running",
      options: {},
      followup() {},
      steer() {},
      cancel() {},
      whenIdle: () => Promise.resolve(),
    },
  };
}

describe("progressive disclosure in shared REPL", () => {
  const cleanups: Array<() => void | Promise<void>> = [];

  afterEach(async () => {
    for (const fn of cleanups.splice(0).reverse()) {
      await fn();
    }
  });

  test("discloses core guide once on first discovery call without mutating JS return value, then discloses contextual tips on demand", async () => {
    const repl = await open_swarm_repl(
      async (method, args) => {
        if (method === "health") {
          return {
            ok: true,
            pid: 123,
            rssBytes: 1024,
            socketPath: "/tmp/test.sock",
            activeRuns: 0,
            trackedRuns: 0,
            trackedBatches: 0,
            lanes: {
              llm: { limit: 16, active: 0, queued: 0 },
              "io-light": { limit: 8, active: 0, queued: 0 },
              search: { limit: 2, active: 0, queued: 0 },
              "exec-heavy": { limit: 1, active: 0, queued: 0 },
            },
            runtimes: {
              none: { available: true, presetId: null, candidates: [], reason: null },
              direct: { available: true, presetId: "swarm-native", candidates: ["swarm-native"], reason: null },
              bun: { available: true, presetId: "swarm-ptc-bun", candidates: ["swarm-ptc-bun", "ptc"], reason: null },
              psychoscript: { available: false, presetId: null, candidates: ["swarm-ptc-psychoscript", "ptc-psychoscript"], reason: "Not installed" },
              jillclimb: { available: false, presetId: null, candidates: ["swarm-ptc-jillclimb", "ptc-jillclimb"], reason: "Not installed" },
            },
          };
        }
        if (method === "models") {
          return { providers: [{ id: "deepseek-account", models: [{ id: "deepseek-flash" }] }] };
        }
        if (method === "spawn") {
          return { runId: "run_1", input: args[0] };
        }
        return { ok: true };
      },
      { toolNames: MCP_SWARM_TOOL_NAMES },
    );
    cleanups.push(() => repl.close());

    // First call: health() returns pure HealthResponse, and core guide arrives via side-channel notes
    const first = await repl.evaluate_with_notes("await swarm.health()");
    expect(() => health_response_schema.parse(first.value)).not.toThrow();
    expect(first.notes.length).toBe(1);
    expect(first.notes[0]).toContain("DSH Swarm Guide");
    expect(first.notes[0]).toContain("wait_for_event");

    // Second discovery call: core guide is NOT repeated
    const second = await repl.evaluate_with_notes("await swarm.models()");
    expect(second.notes).toEqual([]);

    // First readonly/workspace spawn discloses worker best-practices tip once
    const third = await repl.evaluate_with_notes(
      `await swarm.spawn({ prompt: "audit", profile: "readonly", cwd: "/tmp" })`,
    );
    expect(third.notes.length).toBe(1);
    expect(third.notes[0]).toContain("Worker Best Practices");

    // Second workspace spawn does not repeat worker tip, but schema triggers structured output tip once
    const fourth = await repl.evaluate_with_notes(
      `await swarm.spawn({ prompt: "extract", profile: "workspace", cwd: "/tmp", schema: { type: "object" } })`,
    );
    expect(fourth.notes.length).toBe(1);
    expect(fourth.notes[0]).toContain("Structured Output Tip");

    // Subsequent call with both profile & schema has zero notes
    const fifth = await repl.evaluate_with_notes(
      `await swarm.spawn({ prompt: "extract 2", profile: "workspace", cwd: "/tmp", schema: { type: "object" } })`,
    );
    expect(fifth.notes).toEqual([]);

    // Explicit help("guide") re-displays the complete guide (e.g. after context compaction)
    const full = await repl.evaluate_with_notes(`await swarm.help("guide")`);
    expect(typeof full.value).toBe("string");
    expect(full.value as string).toContain("DSH Swarm Guide");
    expect(full.value as string).toContain("Worker Best Practices");
    expect(full.value as string).toContain("Structured Output Tip");
    expect(full.notes).toEqual([]);
  });

  test("explicit swarm.help() on first call embeds core guide directly without duplicating side-channel notes", async () => {
    const repl = await open_swarm_repl(async () => ({ ok: true }), {
      toolNames: NATIVE_SWARM_TOOL_NAMES,
    });
    cleanups.push(() => repl.close());

    const res = await repl.evaluate_with_notes("await swarm.help()");
    const payload = res.value as { methods: string[]; guide: string };
    expect(payload.methods).toContain("batch");
    expect(payload.guide).toContain("swarm_wait");
    expect(res.notes).toEqual([]);
  });

  test("resets progressive disclosure after evaluationTimeout", async () => {
    const repl = await open_swarm_repl(
      async (method) => {
        if (method === "models") return { ok: true };
        return new Promise((resolve) => setTimeout(() => resolve({ slow: true }), 500));
      },
      { timeoutMs: 80, toolNames: NATIVE_SWARM_TOOL_NAMES },
    );
    cleanups.push(() => repl.close());

    const first = await repl.evaluate_with_notes("await swarm.models()");
    expect(first.notes.length).toBe(1);

    const timedOut = await repl.evaluate_with_notes("await swarm.health()");
    expect((timedOut.value as { event: string; hint: string }).event).toBe("evaluationTimeout");
    expect((timedOut.value as { event: string; hint: string }).hint).toContain("swarm_wait");
    expect((timedOut.value as { event: string; hint: string }).hint).toContain("swarm_js");

    // Fresh VM after reset discloses core guide again on first discovery call
    const afterReset = await repl.evaluate_with_notes("await swarm.models()");
    expect(afterReset.notes.length).toBe(1);
    expect(afterReset.notes[0]).toContain("swarm_wait");
  });
});

describe("BSH native swarm tools (swarm_js & swarm_wait)", () => {
  const cleanups: Array<() => void | Promise<void>> = [];

  afterEach(async () => {
    for (const fn of cleanups.splice(0).reverse()) {
      await fn();
    }
  });

  test("registers BSH-schema-compliant swarm_js and swarm_wait, isolates per-session REPLs, and runs end-to-end in process", async () => {
    const { ctx, registeredTools, createdOptions, emit_host } = make_mock_host({ delayMs: 25 });
    const manager = new SwarmManager(ctx, { socketPath: "/tmp/unused-in-process.sock" });
    const disposeTools = register_native_swarm_tools(ctx, manager);
    cleanups.push(async () => {
      disposeTools();
      await manager.shutdown();
    });

    const jsTool = registeredTools.get("swarm_js");
    const waitTool = registeredTools.get("swarm_wait");
    expect(jsTool).toBeDefined();
    expect(waitTool).toBeDefined();
    expect(jsTool!.host).toBe("independent");
    expect(waitTool!.host).toBe("independent");
    expect(waitTool!.isConcurrencySafe?.({})).toBe(true);

    // Verify parameters and output schemas strictly conform to BSH's assertSupportedJsonSchema subset
    assert_bsh_supported_json_schema(jsTool!.parameters, "swarm_js.parameters");
    assert_bsh_supported_json_schema(jsTool!.output!.schema, "swarm_js.output.schema");
    assert_bsh_supported_json_schema(waitTool!.parameters, "swarm_wait.parameters");
    assert_bsh_supported_json_schema(waitTool!.output!.schema, "swarm_wait.output.schema");

    // Session A: first call gets progressive disclosure guide + sets a persistent global
    const sessAExec = make_exec("swarm_js", "sess_A", { cwd: "/Users/test/workspace-a" });
    const healthOut = (await jsTool!.execute(
      { code: `{ globalThis.owner = "A"; await swarm.health(); }` },
      sessAExec,
    )) as { text: string; notes?: string[] };
    expect(healthOut.notes?.length).toBe(1);
    expect(healthOut.notes![0]).toContain("swarm_wait");

    const rendered = jsTool!.output!.render({}, healthOut);
    expect(rendered.length).toBe(2);
    expect(rendered[1]!.text).toContain("DSH Swarm Guide");

    // Session B: isolated REPL bindings & gets its own first-time guide
    const sessBExec = make_exec("swarm_js", "sess_B", { cwd: "/Users/test/workspace-b" });
    const sessBOut = (await jsTool!.execute(
      { code: `({ owner: globalThis.owner ?? null, m: await swarm.models() })` },
      sessBExec,
    )) as { text: string; notes?: string[] };
    expect(JSON.parse(sessBOut.text).owner).toBeNull();
    expect(sessBOut.notes?.length).toBe(1);

    // Session A: binding persists and batch inherits caller cwd for readonly profile
    const batchOut = (await jsTool!.execute(
      {
        code: `{
          const b = await swarm.batch(
            [{ prompt: "task-1", profile: "readonly" }, { prompt: "task-2", profile: "none" }],
            { concurrency: 2, label: "native-test" },
          );
          globalThis.lastBatchId = b.batchId;
          ({ owner: globalThis.owner, batchId: b.batchId, total: b.total });
        }`,
      },
      sessAExec,
    )) as { text: string; notes?: string[] };
    const batchParsed = JSON.parse(batchOut.text) as { owner: string; batchId: string; total: number };
    expect(batchParsed.owner).toBe("A");
    expect(batchParsed.total).toBe(2);
    // Worker best-practices tip disclosed on first readonly task
    expect(batchOut.notes?.length).toBe(1);
    expect(batchOut.notes![0]).toContain("Worker Best Practices");

    // Immediate non-blocking swarm_wait returns nextCall.tool === "swarm_wait" and lossless JSON
    const waitImmediate = (await waitTool!.execute(
      { batchId: batchParsed.batchId, mode: "all", timeoutMs: 0 },
      make_exec("swarm_wait", "sess_A"),
    )) as { allDone: boolean; nextCall: { tool: string } | null };
    assert_no_undefined_values(waitImmediate);
    if (!waitImmediate.allDone) {
      expect(waitImmediate.nextCall?.tool).toBe("swarm_wait");
    }

    // Blocking wait until all runs finish
    const waitDone = (await waitTool!.execute(
      { batchId: batchParsed.batchId, mode: "all", timeoutMs: 5_000 },
      make_exec("swarm_wait", "sess_A"),
    )) as { allDone: boolean; nextCall: null; runs: Array<{ text: string | null }> };
    assert_no_undefined_values(waitDone);
    expect(waitDone.allDone).toBe(true);
    expect(waitDone.nextCall).toBeNull();
    expect(waitDone.runs.map((r) => r.text).sort()).toEqual(["reply:task-1", "reply:task-2"]);

    // Verify readonly worker inherited caller cwd while none worker did not require cwd
    expect(createdOptions.some((o) => o.cwd === "/Users/test/workspace-a")).toBe(true);

    // Dispose batch from Session A using saved binding
    const disposeOut = (await jsTool!.execute(
      { code: "await swarm.dispose(globalThis.lastBatchId)" },
      sessAExec,
    )) as { text: string; notes?: string[] };
    expect(JSON.parse(disposeOut.text).disposedRunIds.length).toBe(2);

    // Emitting session/disposed tears down Session A's REPL (next call starts fresh)
    emit_host("session/disposed", { id: "sess_A" });
    const afterDispose = (await jsTool!.execute(
      { code: `({ owner: globalThis.owner ?? null, h: await swarm.health() })` },
      sessAExec,
    )) as { text: string; notes?: string[] };
    expect(JSON.parse(afterDispose.text).owner).toBeNull();
    expect(afterDispose.notes?.length).toBe(1);
  });

  test("blocks swarm worker sessions from invoking swarm_js or swarm_wait and respects abort signal", async () => {
    const { ctx, registeredTools } = make_mock_host({ delayMs: 250 });
    const manager = new SwarmManager(ctx, { socketPath: "/tmp/unused-guard.sock" });
    const disposeTools = register_native_swarm_tools(ctx, manager);
    cleanups.push(async () => {
      disposeTools();
      await manager.shutdown();
    });

    const jsTool = registeredTools.get("swarm_js")!;
    const waitTool = registeredTools.get("swarm_wait")!;

    await expect(
      jsTool.execute({ code: "await swarm.health()" }, make_exec("swarm_js", "swarm-run_abc123")),
    ).rejects.toThrow("not permitted");

    await expect(
      waitTool.execute({ ids: ["run_1"] }, make_exec("swarm_wait", "swarm-run_abc123")),
    ).rejects.toThrow("not permitted");

    // Verify abort signal cancels swarm_wait promptly
    const spawnRes = (await jsTool.execute(
      { code: `await swarm.spawn({ prompt: "slow-task" })` },
      make_exec("swarm_js", "sess_abort"),
    )) as { text: string };
    const { runId } = JSON.parse(spawnRes.text) as { runId: string };

    const ac = new AbortController();
    setTimeout(() => ac.abort(new Error("user cancelled")), 25);
    const start = Date.now();
    const waitRes = (await waitTool.execute(
      { ids: [runId], mode: "all", timeoutMs: 10_000 },
      make_exec("swarm_wait", "sess_abort", { signal: ac.signal }),
    )) as { wokeReason: string; nextCall: { tool: string } | null };
    expect(Date.now() - start).toBeLessThan(200);
    expect(waitRes.wokeReason).toBe("timeout");
    expect(waitRes.nextCall?.tool).toBe("swarm_wait");
  });
});
