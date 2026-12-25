import { afterEach, describe, expect, test } from "bun:test";
import { create_run_input, type RuntimeKind } from "@herbin/dsh-swarm-protocol";
import type {
  HostAgent,
  HostAgentContext,
  HostAgentHandle,
  HostAgentPresetInfo,
  HostContext,
  HostCreateAgentOptions,
  HostPromptAssembly,
  HostPtcRuntime,
  HostSessionEvent,
  HostToolDefinition,
  HostToolDispatchExecution,
  HostToolExecutionResult,
  HostToolRegistry,
  HostUserMessage,
} from "../src/host-types.ts";
import { SwarmManager, type SwarmManagerOptions } from "../src/runner.ts";

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

interface PresetSpec extends HostAgentPresetInfo {
  readonly isPtc?: boolean;
  readonly tools?: readonly string[];
  readonly mountError?: string;
  /** Simulate an isolated cordis:group ptcRuntime service exposed only via agentPresets.serviceFor(). */
  readonly isolatedPtcRuntime?: boolean;
  /** Simulate a broken/missing isolated service (serviceFor returns undefined). */
  readonly missingIsolatedService?: boolean;
}

interface RecordedPromptSection {
  readonly name: string;
  readonly text: string;
  readonly complete?: boolean;
}

interface AgentExecutionHook {
  readonly run: (helpers: {
    readonly agent: HostAgent;
    readonly invoke_tool: (name: string, args: unknown, inner?: () => Promise<HostToolExecutionResult>) => Promise<HostToolExecutionResult>;
    readonly assemble_prompt: (sections: HostPromptAssembly["sections"]) => Promise<HostPromptAssembly>;
    readonly append_event: (type: string, data: Record<string, unknown>) => void;
    readonly get_declared_tools: () => readonly string[];
    readonly register_agent_local_tool: (name: string) => () => void;
    readonly signal: AbortSignal;
  }) => Promise<void>;
}

function make_mock_tool(name: string): HostToolDefinition {
  return {
    name,
    description: `Mock tool ${name}`,
    parameters: { type: "object" },
    async execute() {
      return { ok: true, name };
    },
  };
}

class MockPresetBshHost {
  readonly mountedPresets: Array<{ readonly sessionId: string; readonly presetId: string }> = [];
  readonly restrictions: Array<{ readonly sessionId: string; readonly allow?: readonly string[] }> = [];
  readonly promptSections = new Map<string, RecordedPromptSection[]>();
  readonly assembledPrompts = new Map<string, HostPromptAssembly>();
  readonly suppressedRuntimeSessions = new Set<string>();
  /** Tracks release calls per runtime label ("host-bun" or presetId) and owner sessionId. */
  readonly releasedByRuntime: Array<{ readonly runtimeId: string; readonly ownerId: string; readonly beforeDispose: boolean }> = [];
  readonly disposedSessions: string[] = [];
  readonly bashConcurrency = { active: 0, peak: 0 };
  /** Active owners per runtime id to verify workerStats-like isolation. */
  readonly activeOwnersByRuntime = new Map<string, Set<string>>();

  private readonly presets = new Map<string, PresetSpec>();
  private readonly presetToolDefs = new Map<string, Map<string, HostToolDefinition>>();
  private readonly isolatedRuntimes = new Map<string, HostPtcRuntime>();
  private readonly hostBunRuntime: HostPtcRuntime;
  private readonly onTurn?: (prompt: string) => AgentExecutionHook | undefined;
  private readonly injectCuaRunCode: boolean;

  constructor(
    presets: readonly PresetSpec[],
    onTurn?: (prompt: string) => AgentExecutionHook | undefined,
    options: { readonly injectCuaRunCode?: boolean } = {},
  ) {
    this.onTurn = onTurn;
    this.injectCuaRunCode = options.injectCuaRunCode ?? false;
    this.hostBunRuntime = this.create_tracked_runtime("host-bun");
    for (const preset of presets) {
      this.set_preset(preset);
    }
  }

  private create_tracked_runtime(runtimeId: string): HostPtcRuntime {
    const owners = new Set<string>();
    this.activeOwnersByRuntime.set(runtimeId, owners);
    return {
      language: "typescript",
      executionInstructions: `Mock runtime ${runtimeId}`,
      workerStats: () => ({ total: owners.size, idle: owners.size, busy: 0 }),
      release: async (owner: unknown) => {
        const ownerId = (owner as { id?: string } | undefined)?.id ?? "unknown";
        owners.delete(ownerId);
        this.releasedByRuntime.push({
          runtimeId,
          ownerId,
          beforeDispose: !this.disposedSessions.includes(ownerId),
        });
      },
    };
  }

  set_preset(preset: PresetSpec): void {
    this.presets.set(preset.id, preset);
    const defs = new Map<string, HostToolDefinition>();
    for (const name of preset.tools ?? []) {
      defs.set(name, make_mock_tool(name));
    }
    this.presetToolDefs.set(preset.id, defs);
    if (preset.isolatedPtcRuntime && !this.isolatedRuntimes.has(preset.id)) {
      this.isolatedRuntimes.set(preset.id, this.create_tracked_runtime(preset.id));
    }
  }

  mark_owner_active(runtimeId: string, sessionId: string): void {
    const owners = this.activeOwnersByRuntime.get(runtimeId);
    if (owners) owners.add(sessionId);
  }

  create_context(): HostContext {
    const host = this;
    const sessionDataSvc = {
      getState: () => undefined,
      getStates: () => ({ asOfSeq: -1, states: {}, meta: {} }),
    };

    const agentPresetByCtx = new WeakMap<HostAgentContext, PresetSpec>();

    const agentPresets = {
      async list(): Promise<readonly HostAgentPresetInfo[]> {
        return [...host.presets.values()].map(({ id, name, description, broken }) => ({
          id,
          ...(name !== undefined ? { name } : {}),
          ...(description !== undefined ? { description } : {}),
          ...(broken !== undefined ? { broken } : {}),
        }));
      },
      async resolve(presetId?: string): Promise<HostAgentPresetInfo> {
        const found = presetId ? host.presets.get(presetId) : undefined;
        if (!found) throw new Error(`Unknown agent preset: ${presetId}`);
        return {
          id: found.id,
          ...(found.broken !== undefined ? { broken: found.broken } : {}),
        };
      },
      async mount(agentCtx: HostAgentContext, presetId?: string): Promise<unknown> {
        if (!presetId) throw new Error("presetId required");
        const spec = host.presets.get(presetId);
        if (!spec || spec.broken) {
          throw new Error(spec?.broken ?? `Unknown preset: ${presetId}`);
        }
        if (spec.mountError) {
          throw new Error(spec.mountError);
        }
        const internal = agentCtx as HostAgentContext & {
          __mountPreset(spec: PresetSpec): void;
          __sessionId: string;
        };
        internal.__mountPreset(spec);
        agentPresetByCtx.set(agentCtx, spec);
        host.mountedPresets.push({ sessionId: internal.__sessionId, presetId });
        return { id: presetId };
      },
      serviceFor<T = unknown>(agent: { readonly ctx: HostAgentContext }, name: string): T | undefined {
        if (name !== "ptcRuntime") return undefined;
        const spec = agentPresetByCtx.get(agent.ctx);
        if (!spec || spec.missingIsolatedService) return undefined;
        if (spec.isolatedPtcRuntime) {
          return host.isolatedRuntimes.get(spec.id) as T | undefined;
        }
        return undefined;
      },
    };

    return {
      agents: {
        async create(options: HostCreateAgentOptions): Promise<HostAgentHandle> {
          const sessionId = options.sessionId;
          const listeners = new Map<string, Array<(...args: any[]) => any>>();
          const scopedTools = new Map<string, HostToolDefinition>();
          const guards: Array<(exec: any) => any> = [];
          const sections: RecordedPromptSection[] = [];
          host.promptSections.set(sessionId, sections);

          let mountedSpec: PresetSpec | undefined;
          let restrictedAllow: readonly string[] | undefined;
          let customRoot: HostToolRegistry | undefined;

          const emit = (event: string, ...args: unknown[]) => {
            for (const fn of listeners.get(event) ?? []) fn(...args);
          };

          const run_waterfall = async <T>(event: string, args: unknown[], terminal: () => Promise<T>): Promise<T> => {
            const list = listeners.get(event) ?? [];
            const invoke = (idx: number): Promise<T> => {
              if (idx >= list.length) return terminal();
              return Promise.resolve(list[idx]!(...args, () => invoke(idx + 1)));
            };
            return invoke(0);
          };

          const inheritedDefs = (): Map<string, HostToolDefinition> => {
            if (!mountedSpec) return new Map();
            return host.presetToolDefs.get(mountedSpec.id) ?? new Map();
          };

          // Mirrors BSH ToolsService.visible(agent): restrict() masks inherited tools,
          // while agent's own registrations (scopedTools) are EXEMPT from restrict()!
          const visibleRegistrations = (): Map<string, HostToolDefinition> => {
            const visible = new Map<string, HostToolDefinition>();
            for (const [name, def] of inheritedDefs()) {
              if (restrictedAllow === undefined || restrictedAllow.includes(name)) {
                visible.set(name, def);
              }
            }
            for (const [name, def] of scopedTools) {
              visible.set(name, def);
            }
            return visible;
          };

          const registrationsSource = {
            get(name: string): HostToolDefinition | undefined {
              return visibleRegistrations().get(name);
            },
            getAll(): readonly HostToolDefinition[] {
              return [...visibleRegistrations().values()];
            },
          };

          const agentCtx = {
            __sessionId: sessionId,
            __mountPreset(spec: PresetSpec) {
              mountedSpec = spec;
            },
            tools: {
              register(tool: HostToolDefinition) {
                scopedTools.set(tool.name, tool);
                return () => {
                  if (scopedTools.get(tool.name) === tool) scopedTools.delete(tool.name);
                };
              },
              restrict(filter: { readonly allow?: readonly string[]; readonly deny?: readonly string[] }) {
                if ([...(filter.allow ?? []), ...(filter.deny ?? [])].includes("run_code")) {
                  throw new Error('tools.restrict() cannot name reserved PTC program entry "run_code"');
                }
                const known = new Set(inheritedDefs().keys());
                const unknown = (filter.allow ?? []).filter((name) => !known.has(name));
                if (unknown.length > 0) {
                  throw new Error(`tools.restrict() names unknown inherited tools: ${unknown.join(", ")}`);
                }
                restrictedAllow = filter.allow;
                host.restrictions.push({ sessionId, allow: filter.allow });
                return () => {};
              },
              guard(fn: (exec: any) => any) {
                guards.push(fn);
                return () => {};
              },
              setRoot(registry: HostToolRegistry) {
                registry.include(registrationsSource);
                customRoot = registry;
                return () => {
                  if (customRoot === registry) customRoot = undefined;
                };
              },
              getAll() {
                if (customRoot) return customRoot.getAll(agent);
                // Mirrors real BSH PtcToolRegistry: getAll() only returns [run_code] when PTC root is mounted.
                if (mountedSpec?.isPtc) {
                  return [make_mock_tool("run_code")];
                }
                return registrationsSource.getAll();
              },
              getRegistration(name: string) {
                return visibleRegistrations().get(name);
              },
            },
            systemPrompt: {
              section(entry: { readonly name: string; readonly text: string | (() => string); readonly complete?: boolean }) {
                const text = typeof entry.text === "function" ? entry.text() : entry.text;
                sections.push({ name: entry.name, text, complete: entry.complete });
                return () => {};
              },
              suppressRuntimeContext() {
                host.suppressedRuntimeSessions.add(sessionId);
                return () => {};
              },
              getSectionOrder() {
                return 9500;
              },
            },
            get<T = unknown>(name: string): T | undefined {
              // Mirrors real BSH: agent.ctx.get("ptcRuntime") ALWAYS sees the host root Bun ptcRuntime,
              // NEVER an isolated preset group's ptcRuntime!
              if (name === "ptcRuntime") {
                return host.hostBunRuntime as T;
              }
              return undefined;
            },
            on(event: string, listener: (...args: any[]) => any) {
              const list = listeners.get(event) ?? [];
              list.push(listener);
              listeners.set(event, list);
              return () => {
                const idx = list.indexOf(listener);
                if (idx !== -1) list.splice(idx, 1);
              };
            },
          } as HostAgentContext;

          let seq = 0;
          const append_event = (type: string, data: Record<string, unknown>) => {
            seq += 1;
            const ev: HostSessionEvent = { type, seq, time: Date.now(), data };
            emit("session/event", agent.session, ev);
          };

          let status: "idle" | "running" = "idle";
          let activeController: AbortController | undefined;
          let idlePromise = Promise.resolve();

          const agent: HostAgent = {
            id: sessionId,
            ctx: agentCtx,
            options: options.agentOptions ?? {},
            get status() {
              return status;
            },
            session: {
              id: sessionId,
              header: {
                version: 4,
                id: sessionId,
                createdAt: Date.now(),
                isSeeded: false,
                ...(options.meta?.cwd ? { cwd: options.meta.cwd } : {}),
                ...(options.meta?.origin ? { origin: options.meta.origin } : {}),
              },
              append: append_event,
            },
            followup(message: HostUserMessage) {
              const promptText = message.content.map((b) => b.text ?? "").join("");
              status = "running";
              activeController = new AbortController();
              const controller = activeController;

              const assemble_prompt = async (initialSections: HostPromptAssembly["sections"]) => {
                const assembly: HostPromptAssembly = {
                  sections: initialSections,
                  contexts: [],
                  variables: {},
                };
                const transformed = await run_waterfall("system-prompt/assemble", [assembly, {}], async () => assembly);
                host.assembledPrompts.set(sessionId, transformed);
                return transformed;
              };

              const invoke_tool = async (
                name: string,
                args: unknown,
                inner?: () => Promise<HostToolExecutionResult>,
              ): Promise<HostToolExecutionResult> => {
                let concluded = false;
                const exec: HostToolDispatchExecution & { concludeTurn(): void } = {
                  name,
                  args,
                  agent,
                  signal: controller.signal,
                  concludeTurn() {
                    concluded = true;
                  },
                };
                const guardDenial = guards.map((g) => g(exec)).find(Boolean);
                if (guardDenial) {
                  const denied: HostToolExecutionResult = { isError: true, error: { message: String(guardDenial) } };
                  emit("tools/result", exec, denied);
                  return denied;
                }
                if (customRoot && !customRoot.get(name, agent)) {
                  const notFound: HostToolExecutionResult = { isError: true, error: { message: `UNKNOWN_TOOL: ${name}` } };
                  emit("tools/result", exec, notFound);
                  return notFound;
                }
                const result = await run_waterfall<HostToolExecutionResult>("tools/execute", [exec], async () => {
                  if (inner) return inner();
                  const scoped = scopedTools.get(name);
                  if (scoped) {
                    const value = await scoped.execute(args, exec);
                    return { isError: false, value, content: [{ type: "text", text: JSON.stringify(value) }] };
                  }
                  if (restrictedAllow && !restrictedAllow.includes(name) && name !== "run_code") {
                    return { isError: true, error: { message: `Tool "${name}" is not allowed.` } };
                  }
                  if (name === "bash") {
                    host.bashConcurrency.active += 1;
                    host.bashConcurrency.peak = Math.max(host.bashConcurrency.peak, host.bashConcurrency.active);
                    await delay(25);
                    host.bashConcurrency.active -= 1;
                  }
                  return { isError: false, content: [{ type: "text", text: `ok:${name}` }] };
                });
                emit("tools/result", exec, result);
                if (concluded) {
                  // Marker for structured_output capture.
                }
                return result;
              };

              idlePromise = (async () => {
                try {
                  append_event("step/start", { turn: 1, step: 1 });
                  const defaultSections: HostPromptAssembly["sections"] = [
                    ...sections.map((s, idx) => ({ name: s.name, order: idx, text: s.text })),
                    { name: "harness:identity", order: 10, text: "DeepSeek Harness" },
                    { name: "deployment:persona-prefix", order: 20, text: "Desktop coding persona" },
                    { name: "skills:catalog", order: 30, text: "Desktop skills" },
                    ...(mountedSpec?.isPtc
                      ? [
                          { name: "tools:ptc-only", order: 100, text: "Only call run_code." },
                          { name: "tools:sdk", order: 101, text: "declare namespace tools { ... }" },
                        ]
                      : []),
                  ];
                  await assemble_prompt(defaultSections);

                  // Track simulated active worker when a PTC runtime runs.
                  if (mountedSpec?.isPtc) {
                    const rtId = mountedSpec.isolatedPtcRuntime ? mountedSpec.id : "host-bun";
                    host.mark_owner_active(rtId, sessionId);
                  }

                  const hook = host.onTurn?.(promptText);
                  if (hook) {
                    await hook.run({
                      agent,
                      invoke_tool,
                      assemble_prompt,
                      append_event,
                      get_declared_tools: () => (agentCtx.tools.getAll?.(agent) ?? []).map((t) => t.name),
                      register_agent_local_tool: (name: string) => agentCtx.tools.register(make_mock_tool(name)),
                      signal: controller.signal,
                    });
                  } else {
                    append_event("assistant/message", {
                      message: { content: [{ type: "text", text: `done:${mountedSpec?.id ?? "none"}:${promptText}` }] },
                    });
                  }
                  append_event("turn/end", { reason: { kind: "completed" } });
                } catch {
                  append_event("turn/end", { reason: { kind: "cancelled" } });
                } finally {
                  status = "idle";
                }
              })();
            },
            steer() {},
            cancel() {
              activeController?.abort("cancelled");
            },
            async whenIdle() {
              await idlePromise;
            },
          };

          if (options.setup) {
            await options.setup(agentCtx, agent);
          }

          // Simulate BSH's CUA plugin reacting to `agent/created` by registering `cua_run_code`
          // directly on the Agent's own scope AFTER setup!
          if (host.injectCuaRunCode) {
            scopedTools.set("cua_run_code", make_mock_tool("cua_run_code"));
          }

          return {
            agent,
            async dispose() {
              activeController?.abort("disposed");
              await idlePromise.catch(() => {});
              host.disposedSessions.push(sessionId);
            },
          };
        },
      },
      llm: {
        listProviders: () => [{ id: "deepseek-account", name: "DeepSeek" }],
        listModels: async () => [{ id: "deepseek-flash", name: "DeepSeek Flash" }],
      },
      sessionData: sessionDataSvc,
      get<T = unknown>(name: string): T | undefined {
        if (name === "agentPresets") return agentPresets as T;
        if (name === "sessionData") return sessionDataSvc as T;
        return undefined;
      },
      effect: () => () => {},
      on: () => () => {},
    };
  }
}

describe("dsh-swarm runtime selection & PTC integration", () => {
  const managers: SwarmManager[] = [];

  afterEach(async () => {
    while (managers.length > 0) {
      await managers.pop()!.shutdown();
    }
  });

  function create_manager(host: MockPresetBshHost, options: Partial<SwarmManagerOptions> = {}): SwarmManager {
    const manager = new SwarmManager(host.create_context(), {
      socketPath: "/tmp/test-runtimes.sock",
      ...options,
    });
    managers.push(manager);
    return manager;
  }

  test("validates runtime/profile/allowTools combinations and rejects reserved run_code in allowTools", () => {
    expect(() =>
      create_run_input.parse({ prompt: "x", profile: "readonly", allowTools: ["run_code", "read"] }),
    ).toThrow(/run_code/);

    expect(() =>
      create_run_input.parse({ prompt: "x", runtime: "none", profile: "readonly" }),
    ).toThrow(/cannot be combined/);

    expect(() =>
      create_run_input.parse({ prompt: "x", runtime: "none", allowTools: ["read"] }),
    ).toThrow(/cannot be combined/);

    expect(() =>
      create_run_input.parse({ prompt: "x", runtime: "direct", profile: "none" }),
    ).toThrow(/requires at least one tool/);

    // Pure sandboxed TS execution (runtime PTC + profile none) is valid and least-privilege
    expect(() =>
      create_run_input.parse({ prompt: "compute", runtime: "jillclimb" }),
    ).not.toThrow();
  });

  test("probes runtime availability via health() and fails closed when an unavailable or broken PTC runtime is requested", async () => {
    const host = new MockPresetBshHost([
      { id: "swarm-native", tools: ["read", "grep", "glob", "edit", "bash"] },
      { id: "swarm-ptc-bun", isPtc: true, tools: ["read", "grep", "glob", "edit", "bash"] },
      { id: "ptc-psychoscript", isPtc: true, isolatedPtcRuntime: true, broken: "missing psychoscript worker" },
      // jillclimb intentionally uninstalled
    ]);
    const manager = create_manager(host);

    const health = await manager.get_health();
    expect(health.runtimes.none).toMatchObject({ available: true, presetId: null });
    expect(health.runtimes.direct).toMatchObject({ available: true, presetId: "swarm-native" });
    expect(health.runtimes.bun).toMatchObject({ available: true, presetId: "swarm-ptc-bun" });
    expect(health.runtimes.psychoscript.available).toBe(false);
    expect(health.runtimes.psychoscript.reason).toContain("missing psychoscript worker");
    expect(health.runtimes.jillclimb.available).toBe(false);
    expect(health.runtimes.jillclimb.reason).toContain("jillclimb");

    // Requesting unavailable or broken PTC runtimes fails loudly before creating any run (zero silent downgrade)
    await expect(
      manager.create_run(create_run_input.parse({ prompt: "audit", profile: "readonly", runtime: "jillclimb" })),
    ).rejects.toMatchObject({ status: 503, code: "runtime_unavailable" });

    await expect(
      manager.create_run(create_run_input.parse({ prompt: "audit", profile: "readonly", runtime: "psychoscript" })),
    ).rejects.toMatchObject({ status: 503, code: "runtime_unavailable" });

    expect(host.mountedPresets.length).toBe(0);

    // Existing direct and none paths continue working unaffected when external PTC plugins are absent
    const directRun = await manager.create_run(create_run_input.parse({ prompt: "read", profile: "readonly" }));
    expect(directRun.runtime).toBe("direct");
    expect(directRun.presetId).toBe("swarm-native");
    const waited = await manager.wait({ ids: [directRun.runId], mode: "all", timeoutMs: 5_000 });
    expect(waited.runs[0]!.status).toBe("completed");
  });

  test("blocks agent-local tool leaks (cua_run_code and forged local shadows) on none and direct paths while keeping structured_output working", async () => {
    const declaredByPrompt = new Map<string, readonly string[]>();
    const cuaBlockedByPrompt = new Map<string, boolean>();
    const shadowBlockedByPrompt = new Map<string, boolean>();

    const host = new MockPresetBshHost(
      [{ id: "swarm-native", tools: ["read", "grep", "glob", "edit", "bash"] }],
      (prompt) => ({
        async run({ get_declared_tools, invoke_tool, register_agent_local_tool, append_event }) {
          // Register a forged agent-local `write` tool and a forged `read` shadow after setup.
          const undoWrite = register_agent_local_tool("write");
          try {
            declaredByPrompt.set(prompt, get_declared_tools());
            const cuaRes = await invoke_tool("cua_run_code", { code: "1+1" });
            cuaBlockedByPrompt.set(prompt, Boolean(cuaRes.isError));
            const writeRes = await invoke_tool("write", { path: "/tmp/x" });
            shadowBlockedByPrompt.set(prompt, Boolean(writeRes.isError));

            if (prompt === "direct-schema") {
              await invoke_tool("structured_output", { ok: true });
            } else {
              append_event("assistant/message", {
                message: { content: [{ type: "text", text: `checked:${prompt}` }] },
              });
            }
          } finally {
            undoWrite();
          }
        },
      }),
      { injectCuaRunCode: true },
    );
    const manager = create_manager(host);

    const noneRun = await manager.create_run(create_run_input.parse({ prompt: "none-only", runtime: "none" }));
    const directRead = await manager.create_run(
      create_run_input.parse({ prompt: "direct-read", runtime: "direct", allowTools: ["read"] }),
    );
    const directSchema = await manager.create_run(
      create_run_input.parse({
        prompt: "direct-schema",
        runtime: "direct",
        allowTools: ["read"],
        schema: {
          type: "object",
          properties: { ok: { type: "boolean" } },
          required: ["ok"],
          additionalProperties: false,
        },
      }),
    );

    const waited = await manager.wait(
      { ids: [noneRun.runId, directRead.runId, directSchema.runId], mode: "all", timeoutMs: 5_000 },
    );
    expect(waited.runs.every((r) => r.status === "completed")).toBe(true);

    // Final declared tools strictly match exact whitelist (zero cua_run_code, zero forged write)
    expect(declaredByPrompt.get("none-only")).toEqual([]);
    expect(declaredByPrompt.get("direct-read")).toEqual(["read"]);
    expect([...(declaredByPrompt.get("direct-schema") ?? [])].sort()).toEqual(["read", "structured_output"]);
    expect(waited.runs[2]!.structured).toEqual({ ok: true });

    // Calling leaked agent-local tools is rejected on every path
    expect(cuaBlockedByPrompt.get("none-only")).toBe(true);
    expect(cuaBlockedByPrompt.get("direct-read")).toBe(true);
    expect(shadowBlockedByPrompt.get("direct-read")).toBe(true);
  });

  test("acquires and releases isolated ptcRuntime via agentPresets.serviceFor (never host Bun) across cancel, timeout, dispose, and never falls back for PS/JC", async () => {
    const host = new MockPresetBshHost(
      [
        { id: "swarm-ptc-bun", isPtc: true, tools: ["read"] },
        { id: "ptc-psychoscript", isPtc: true, isolatedPtcRuntime: true, tools: ["read"] },
        { id: "ptc-jillclimb", isPtc: true, isolatedPtcRuntime: true, tools: ["read"] },
        { id: "broken-isolation-jc", isPtc: true, isolatedPtcRuntime: true, missingIsolatedService: true, tools: ["read"] },
      ],
      (prompt) => {
        if (!prompt.startsWith("hold-")) return undefined;
        return {
          async run({ signal }) {
            await new Promise<void>((resolve, reject) => {
              const timer = setTimeout(resolve, 10_000);
              signal.addEventListener(
                "abort",
                () => {
                  clearTimeout(timer);
                  reject(new Error("aborted"));
                },
                { once: true },
              );
            });
          },
        };
      },
    );
    const manager = create_manager(host);

    // 1. Run PS and JC concurrently; normal completion keeps retained runtime alive until dispose
    const psRun = await manager.create_run(
      create_run_input.parse({ prompt: "done-ps", profile: "readonly", runtime: "psychoscript" }),
    );
    const jcRun = await manager.create_run(
      create_run_input.parse({ prompt: "done-jc", profile: "readonly", runtime: "jillclimb" }),
    );
    await manager.wait({ ids: [psRun.runId, jcRun.runId], mode: "all", timeoutMs: 5_000 });
    expect(host.activeOwnersByRuntime.get("ptc-psychoscript")?.size).toBe(1);
    expect(host.activeOwnersByRuntime.get("ptc-jillclimb")?.size).toBe(1);

    // Disposing PS releases ONLY ptc-psychoscript (before handle.dispose!), leaving host-bun untouched and JC intact
    await manager.dispose({ runId: psRun.runId });
    expect(host.activeOwnersByRuntime.get("ptc-psychoscript")?.size).toBe(0);
    expect(host.activeOwnersByRuntime.get("ptc-jillclimb")?.size).toBe(1);
    expect(host.releasedByRuntime).toContainEqual({
      runtimeId: "ptc-psychoscript",
      ownerId: psRun.sessionId,
      beforeDispose: true,
    });
    expect(host.releasedByRuntime.some((r) => r.runtimeId === "host-bun" && r.ownerId === psRun.sessionId)).toBe(false);

    // Disposing JC releases ptc-jillclimb before handle.dispose()
    await manager.dispose({ runId: jcRun.runId });
    expect(host.activeOwnersByRuntime.get("ptc-jillclimb")?.size).toBe(0);
    expect(host.releasedByRuntime).toContainEqual({
      runtimeId: "ptc-jillclimb",
      ownerId: jcRun.sessionId,
      beforeDispose: true,
    });

    // 2. Manual cancel releases the isolated PS runtime immediately
    const holdPs = await manager.create_run(
      create_run_input.parse({ prompt: "hold-ps", profile: "readonly", runtime: "psychoscript" }),
    );
    await delay(25);
    expect(host.activeOwnersByRuntime.get("ptc-psychoscript")?.size).toBe(1);
    await manager.cancel({ runId: holdPs.runId, reason: "manual stop" });
    expect(host.activeOwnersByRuntime.get("ptc-psychoscript")?.size).toBe(0);
    expect(host.releasedByRuntime).toContainEqual({
      runtimeId: "ptc-psychoscript",
      ownerId: holdPs.sessionId,
      beforeDispose: true,
    });

    // 3. Timeout releases the isolated JC runtime immediately
    const holdJc = await manager.create_run(
      create_run_input.parse({ prompt: "hold-jc", profile: "readonly", runtime: "jillclimb", timeoutMs: 1_000 }),
    );
    await delay(25);
    expect(host.activeOwnersByRuntime.get("ptc-jillclimb")?.size).toBe(1);
    const timedOut = await manager.wait({ ids: [holdJc.runId], mode: "all", timeoutMs: 3_000 });
    expect(timedOut.runs[0]!.status).toBe("cancelled");
    expect(host.activeOwnersByRuntime.get("ptc-jillclimb")?.size).toBe(0);

    // 4. PS/JC MUST fail closed (never fall back to host-bun) when agentPresets.serviceFor returns undefined
    const strictManager = create_manager(host, {
      runtimePresets: { jillclimb: "broken-isolation-jc" },
    });
    const badJc = await strictManager.create_run(
      create_run_input.parse({ prompt: "bad-jc", profile: "readonly", runtime: "jillclimb" }),
    );
    const badWaited = await strictManager.wait({ ids: [badJc.runId], mode: "all", timeoutMs: 5_000 });
    expect(badWaited.runs[0]!.status).toBe("failed");
    expect(badWaited.runs[0]!.error).toContain("isolated ptcRuntime");
  });

  test("restricts inner tools.* via getRegistration() under PTC root and preserves tools:ptc-only + tools:sdk without desktop prompt bloat", async () => {
    const host = new MockPresetBshHost([
      { id: "swarm-native", tools: ["read", "grep", "glob", "edit", "bash"] },
      { id: "ptc-psychoscript", isPtc: true, isolatedPtcRuntime: true, tools: ["read", "grep", "glob", "edit", "bash", "subagent"] },
      { id: "swarm-ptc-jillclimb", isPtc: true, isolatedPtcRuntime: true, tools: ["read", "grep", "glob", "edit", "bash", "subagent"] },
      { id: "ptc-jillclimb", isPtc: true, isolatedPtcRuntime: true, tools: ["read", "grep", "glob", "edit", "bash"] },
    ]);
    const manager = create_manager(host);

    // 1. jillclimb prefers lean swarm-ptc-jillclimb over ptc-jillclimb, and restricts inner tools to readonly
    const jcRun = await manager.create_run(
      create_run_input.parse({ prompt: "review", profile: "readonly", runtime: "jillclimb" }),
    );
    expect(jcRun.runtime).toBe("jillclimb");
    expect(jcRun.presetId).toBe("swarm-ptc-jillclimb");

    // 2. psychoscript resolves ptc-psychoscript and respects explicit allowTools
    const psRun = await manager.create_run(
      create_run_input.parse({ prompt: "inspect", allowTools: ["read"], runtime: "psychoscript" }),
    );
    expect(psRun.runtime).toBe("psychoscript");
    expect(psRun.presetId).toBe("ptc-psychoscript");

    const waited = await manager.wait({ ids: [jcRun.runId, psRun.runId], mode: "all", timeoutMs: 5_000 });
    expect(waited.runs.every((r) => r.status === "completed")).toBe(true);

    // Verify inner tool whitelist was NOT wiped to [] even though PTC getAll() returns only [run_code]
    const jcRestrict = host.restrictions.find((r) => r.sessionId === jcRun.sessionId);
    expect(jcRestrict?.allow).toEqual(["read", "grep", "glob"]);

    const psRestrict = host.restrictions.find((r) => r.sessionId === psRun.sessionId);
    expect(psRestrict?.allow).toEqual(["read"]);

    // Verify PTC mode does NOT set complete: true, keeps tools:ptc-only + tools:sdk, and strips desktop sections
    const jcSections = host.promptSections.get(jcRun.sessionId) ?? [];
    const jcMain = jcSections.find((s) => s.name === "swarm:instructions");
    expect(jcMain?.complete).toBeUndefined();

    const jcAssembled = host.assembledPrompts.get(jcRun.sessionId)!;
    expect(jcAssembled.sections.map((s) => s.name)).toEqual(["swarm:instructions", "tools:ptc-only", "tools:sdk"]);
    expect(host.suppressedRuntimeSessions.has(jcRun.sessionId)).toBe(false);
  });

  test("prevents deadlock when run_code dispatches nested exec-heavy bash calls and still serializes inner bash", async () => {
    const host = new MockPresetBshHost(
      [{ id: "swarm-ptc-bun", isPtc: true, tools: ["read", "grep", "glob", "edit", "bash"] }],
      () => ({
        async run({ invoke_tool, append_event }) {
          const outer = await invoke_tool("run_code", { code: "await tools.bash({ command: 'echo ok' })" }, async () => {
            const inner = await invoke_tool("bash", { command: "echo ok" });
            return { isError: inner.isError, content: inner.content };
          });
          append_event("assistant/message", {
            message: { content: [{ type: "text", text: outer.content?.[0]?.text ?? "failed" }] },
          });
        },
      }),
    );
    const manager = create_manager(host, { laneLimits: { "exec-heavy": 1 } });

    const batch = await manager.create_batch({
      concurrency: 3,
      tasks: [0, 1, 2].map((i) =>
        create_run_input.parse({
          prompt: `nested-bash-${i}`,
          profile: "workspace",
          runtime: "bun",
          cwd: "/tmp",
        }),
      ),
    });

    const waited = await manager.wait({ batchId: batch.batchId, mode: "all", timeoutMs: 5_000 });
    expect(waited.allDone).toBe(true);
    expect(waited.runs.every((r) => r.status === "completed" && r.text === "ok:bash")).toBe(true);
    expect(host.bashConcurrency.peak).toBe(1);
  });

  test("captures structured_output invoked inside run_code and adapts prompt instruction for PTC", async () => {
    const host = new MockPresetBshHost(
      [{ id: "ptc-jillclimb", isPtc: true, isolatedPtcRuntime: true, tools: ["read"] }],
      () => ({
        async run({ invoke_tool }) {
          await invoke_tool("run_code", { code: "await tools.structured_output({ verdict: 'pass' })" }, async () => {
            return invoke_tool("structured_output", { verdict: "pass" });
          });
        },
      }),
    );
    const manager = create_manager(host);

    const run = await manager.create_run(
      create_run_input.parse({
        prompt: "judge",
        profile: "readonly",
        runtime: "jillclimb",
        schema: {
          type: "object",
          properties: { verdict: { type: "string" } },
          required: ["verdict"],
          additionalProperties: false,
        },
      }),
    );

    const waited = await manager.wait({ ids: [run.runId], mode: "all", timeoutMs: 5_000 });
    expect(waited.runs[0]!.status).toBe("completed");
    expect(waited.runs[0]!.structured).toEqual({ verdict: "pass" });

    const mainSection = host.promptSections.get(run.sessionId)?.find((s) => s.name === "swarm:instructions");
    expect(mainSection?.text).toContain("tools.structured_output");
  });

  test("supports mixed-runtime batches, custom preset mapping, TTL expiry release, and fails cleanly on setup mount error", async () => {
    const host = new MockPresetBshHost([
      { id: "swarm-native", tools: ["read", "grep", "glob"] },
      { id: "swarm-ptc-bun", isPtc: true, tools: ["read", "grep", "glob"] },
      { id: "custom-ps", isPtc: true, isolatedPtcRuntime: true, tools: ["read", "grep", "glob"] },
      { id: "ptc-jillclimb", isPtc: true, isolatedPtcRuntime: true, tools: ["read", "grep", "glob"] },
      { id: "broken-mount-jc", isPtc: true, isolatedPtcRuntime: true, tools: ["read"], mountError: "rust worker binary missing" },
    ]);

    const manager = create_manager(host, {
      runtimePresets: { psychoscript: "custom-ps" },
      ephemeralTtlMs: 80,
    });

    const runtimes: readonly RuntimeKind[] = ["none", "direct", "bun", "psychoscript", "jillclimb"];
    const batch = await manager.create_batch({
      concurrency: 5,
      tasks: runtimes.map((runtime) =>
        create_run_input.parse({
          prompt: `task-${runtime}`,
          profile: runtime === "none" ? "none" : "readonly",
          runtime,
        }),
      ),
    });

    const done = await manager.wait({ batchId: batch.batchId, mode: "all", timeoutMs: 5_000 });
    expect(done.allDone).toBe(true);
    expect(done.runs.map((r) => [r.runtime, r.presetId])).toEqual([
      ["none", null],
      ["direct", "swarm-native"],
      ["bun", "swarm-ptc-bun"],
      ["psychoscript", "custom-ps"],
      ["jillclimb", "ptc-jillclimb"],
    ]);

    // Wait for TTL expiry to automatically release all 3 PTC runtimes cleanly before handle.dispose()
    await delay(150);
    expect(host.activeOwnersByRuntime.get("host-bun")?.size).toBe(0);
    expect(host.activeOwnersByRuntime.get("custom-ps")?.size).toBe(0);
    expect(host.activeOwnersByRuntime.get("ptc-jillclimb")?.size).toBe(0);

    // Mount error during setup fails cleanly without falling back
    const failManager = create_manager(host, {
      runtimePresets: { jillclimb: "broken-mount-jc" },
    });
    const bad = await failManager.create_run(
      create_run_input.parse({ prompt: "fail", profile: "readonly", runtime: "jillclimb" }),
    );
    const badDone = await failManager.wait({ ids: [bad.runId], mode: "all", timeoutMs: 5_000 });
    expect(badDone.runs[0]!.status).toBe("failed");
    expect(badDone.runs[0]!.error).toContain("rust worker binary missing");
  });
});
