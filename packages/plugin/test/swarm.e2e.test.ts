import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { create_run_input } from "@herbin/dsh-swarm-protocol";
import { SwarmClient } from "../../mcp/src/client.ts";
import { open_swarm_repl } from "../../mcp/src/repl.ts";
import type {
  HostAgent,
  HostAgentContext,
  HostAgentHandle,
  HostContext,
  HostCreateAgentFromDataOptions,
  HostCreateAgentOptions,
  HostSessionData,
  HostSessionEvent,
  HostToolDefinition,
  HostToolDispatchExecution,
  HostToolExecutionResult,
  HostUserMessage,
} from "../src/host-types.ts";
import { MemorySessionData } from "../src/memory-session-data.ts";
import { SwarmManager } from "../src/runner.ts";
import { start_swarm_uds_server, type SwarmUdsServerHandle } from "../src/server.ts";

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

interface SimulatedToolCall {
  readonly name: string;
  readonly args: unknown;
  readonly durationMs?: number;
  readonly resultText?: string;
}

interface SimulatedTurnPlan {
  readonly delayMs?: number;
  readonly steps?: ReadonlyArray<{
    readonly toolCalls?: readonly SimulatedToolCall[];
    readonly replyText?: string;
  }>;
  readonly replyText?: string;
  readonly errorMessage?: string;
}

class MockBshHost {
  readonly createdFromData: HostSessionData[] = [];
  readonly createdPersisted: HostCreateAgentOptions[] = [];
  readonly restrictions: Array<{ readonly sessionId: string; readonly allow?: readonly string[] }> = [];
  readonly appendedEvents = new Map<string, Array<{ readonly type: string; readonly data: Record<string, unknown> }>>();
  readonly emittedEvents: Array<{ readonly event: string; readonly args: readonly unknown[] }> = [];
  readonly receivedSources: string[] = [];
  readonly toolConcurrency = { activeGrep: 0, peakGrep: 0 };
  readonly hostTools = ["read", "read_image", "grep", "glob", "edit", "write", "apply_patch", "bash", "subagent", "workflow"];
  disposedCount = 0;

  private readonly planResolver: (prompt: string, turnIndex: number) => SimulatedTurnPlan;

  constructor(planResolver: (prompt: string, turnIndex: number) => SimulatedTurnPlan) {
    this.planResolver = planResolver;
  }

  create_context(): HostContext {
    const host = this;
    const sessionDataService = {
      getState: () => undefined,
      getStates: () => ({ asOfSeq: -1, states: {}, meta: {} }),
    };

    const create_mock_agent = async (
      sessionId: string,
      agentOptions: HostCreateAgentOptions["agentOptions"],
      setup: HostCreateAgentOptions["setup"],
      headerCwd?: string,
      headerOrigin?: "subagent" | "side" | "rewind",
    ): Promise<HostAgentHandle> => {
      const listeners = new Map<string, Array<(...args: any[]) => any>>();
      const scopedTools = new Map<string, HostToolDefinition>();
      const guards: Array<(exec: any) => any> = [];
      let restrictedAllow: readonly string[] | undefined;
      let suppressedRuntime = false;
      const sessionLog: Array<{ readonly type: string; readonly data: Record<string, unknown> }> = [];
      host.appendedEvents.set(sessionId, sessionLog);

      const emit = (event: string, ...args: unknown[]) => {
        for (const fn of listeners.get(event) ?? []) {
          fn(...args);
        }
      };

      const run_waterfall = async <T>(event: string, args: unknown[], terminal: () => Promise<T>): Promise<T> => {
        const list = listeners.get(event) ?? [];
        const invoke = (idx: number): Promise<T> => {
          if (idx >= list.length) return terminal();
          return Promise.resolve(list[idx]!(...args, () => invoke(idx + 1)));
        };
        return invoke(0);
      };

      const agentCtx: HostAgentContext = {
        tools: {
          register(tool) {
            scopedTools.set(tool.name, tool);
            return () => {
              scopedTools.delete(tool.name);
            };
          },
          restrict(filter) {
            if (filter.allow) {
              for (const name of filter.allow) {
                if (!host.hostTools.includes(name)) {
                  throw new Error(`restrict allow contains unknown host tool: ${name}`);
                }
              }
            }
            restrictedAllow = filter.allow;
            host.restrictions.push({ sessionId, allow: filter.allow });
            return () => {};
          },
          guard(fn) {
            guards.push(fn);
            return () => {};
          },
          getAll() {
            return host.hostTools.map((name) => ({ name }));
          },
        },
        systemPrompt: {
          section() {
            return () => {};
          },
          suppressRuntimeContext() {
            suppressedRuntime = true;
            return () => {};
          },
          getSectionOrder() {
            return 9500;
          },
        },
        get() {
          return undefined;
        },
        on(event, listener) {
          const list = listeners.get(event) ?? [];
          list.push(listener);
          listeners.set(event, list);
          return () => {
            const idx = list.indexOf(listener);
            if (idx !== -1) list.splice(idx, 1);
          };
        },
      };

      let seq = 0;
      const append_session_event = (type: string, data: Record<string, unknown>) => {
        seq += 1;
        sessionLog.push({ type, data });
        const ev: HostSessionEvent = { type, seq, time: Date.now(), data };
        emit("session/event", agent.session, ev);
      };

      let status: "idle" | "running" = "idle";
      let turnIndex = 0;
      let activeController: AbortController | undefined;
      let idlePromise = Promise.resolve();

      const agent: HostAgent = {
        id: sessionId,
        ctx: agentCtx,
        options: agentOptions ?? {},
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
            ...(headerCwd ? { cwd: headerCwd } : {}),
            ...(headerOrigin ? { origin: headerOrigin } : {}),
          },
          append: append_session_event,
        },
        followup(message: HostUserMessage) {
          host.receivedSources.push(message.source.kind);
          const promptText = message.content.map((b) => b.text ?? "").join("");
          const currentTurn = ++turnIndex;
          status = "running";
          activeController = new AbortController();
          const controller = activeController;

          idlePromise = (async () => {
            try {
              const plan = host.planResolver(promptText, currentTurn);
              if (plan.delayMs) {
                await new Promise<void>((resolve, reject) => {
                  const timer = setTimeout(resolve, plan.delayMs);
                  controller.signal.addEventListener(
                    "abort",
                    () => {
                      clearTimeout(timer);
                      reject(new Error("aborted"));
                    },
                    { once: true },
                  );
                });
              }

              if (plan.errorMessage) {
                append_session_event("turn/end", { reason: { kind: "error", message: plan.errorMessage } });
                return;
              }

              const steps = plan.steps ?? [{ replyText: plan.replyText ?? `echo:${promptText}` }];
              let turnConcluded = false;
              for (let s = 0; s < steps.length; s += 1) {
                if (controller.signal.aborted || turnConcluded) break;
                const stepNum = s + 1;
                const decision = await run_waterfall(
                  "agent/pre-step",
                  [{ agent, messages: [message], turn: currentTurn, step: stepNum, signal: controller.signal }],
                  async () => ({ kind: "enter", messages: [message] }),
                );
                if ((decision as { kind?: string })?.kind === "reject") break;

                append_session_event("step/start", { turn: currentTurn, step: stepNum });
                const stepSpec = steps[s]!;

                if (stepSpec.toolCalls && stepSpec.toolCalls.length > 0) {
                  for (const call of stepSpec.toolCalls) {
                    if (controller.signal.aborted) break;
                    const exec: HostToolDispatchExecution & { concludeTurn(): void } = {
                      name: call.name,
                      args: call.args,
                      agent,
                      signal: controller.signal,
                      concludeTurn() {
                        turnConcluded = true;
                      },
                    };

                    const guardDenial = guards.map((g) => g(exec)).find(Boolean);
                    if (guardDenial) {
                      const errRes: HostToolExecutionResult = { isError: true, error: { message: String(guardDenial) } };
                      emit("tools/result", exec, errRes);
                      continue;
                    }

                    const dispatch = async (): Promise<HostToolExecutionResult> => {
                      const scoped = scopedTools.get(call.name);
                      if (scoped) {
                        try {
                          const value = await scoped.execute(call.args, exec);
                          return { isError: false, value, content: [{ type: "text", text: "ok" }] };
                        } catch (error) {
                          return {
                            isError: true,
                            error: { message: error instanceof Error ? error.message : String(error) },
                          };
                        }
                      }

                      if (restrictedAllow && !restrictedAllow.includes(call.name)) {
                        return { isError: true, error: { message: `Tool ${call.name} is restricted` } };
                      }

                      if (call.name === "grep") {
                        host.toolConcurrency.activeGrep += 1;
                        host.toolConcurrency.peakGrep = Math.max(
                          host.toolConcurrency.peakGrep,
                          host.toolConcurrency.activeGrep,
                        );
                      }
                      try {
                        if (call.durationMs) await delay(call.durationMs);
                        return {
                          isError: false,
                          content: [{ type: "text", text: call.resultText ?? `tool:${call.name}` }],
                        };
                      } finally {
                        if (call.name === "grep") host.toolConcurrency.activeGrep -= 1;
                      }
                    };

                    let toolResult = await run_waterfall("tools/execute", [exec], dispatch);
                    const post = (await run_waterfall("tools/post-execute", [exec, toolResult], async () => ({
                      kind: "accept",
                    }))) as { kind?: string; content?: readonly any[] } | undefined;
                    if (post?.kind === "replace" && post.content) {
                      toolResult = { ...toolResult, content: post.content };
                    }
                    emit("tools/result", exec, toolResult);
                  }
                }

                if (stepSpec.replyText !== undefined) {
                  append_session_event("assistant/message", {
                    message: { role: "assistant", content: [{ type: "text", text: stepSpec.replyText }] },
                    usage: { inputTokens: 100, outputTokens: 25, totalTokens: 125 },
                  });
                }
              }

              append_session_event("turn/end", { reason: { kind: "completed" } });
            } catch {
              append_session_event("turn/end", { reason: { kind: "cancelled" } });
            } finally {
              status = "idle";
            }
          })();
        },
        steer(message: HostUserMessage) {
          this.followup(message);
        },
        cancel() {
          activeController?.abort("cancelled");
        },
        whenIdle() {
          return idlePromise;
        },
      };

      if (setup) {
        await setup(agentCtx, agent);
      }

      // Silence unused lint check for suppressedRuntime
      void suppressedRuntime;

      return {
        agent,
        async dispose() {
          activeController?.abort("disposed");
          await idlePromise.catch(() => {});
          host.disposedCount += 1;
        },
      };
    };

    return {
      llm: {
        listProviders: () => [
          { id: "deepseek-gateway", displayName: "DeepSeek Gateway" },
          { id: "openai-responses", displayName: "OpenAI Responses" },
        ],
        listModels: async (provider) =>
          provider === "deepseek-gateway"
            ? [{ id: "deepseek-chat", contextWindow: 131072 }]
            : [{ id: "gpt-5", contextWindow: 400000 }],
        getProviderOrder: () => ["deepseek-gateway", "openai-responses"],
      },
      sessionData: sessionDataService,
      agents: {
        async create(options: HostCreateAgentOptions) {
          host.createdPersisted.push(options);
          return create_mock_agent(
            options.sessionId,
            options.agentOptions,
            options.setup,
            options.meta?.cwd,
            options.meta?.origin,
          );
        },
        async createFromData(data: HostSessionData, options: HostCreateAgentFromDataOptions) {
          host.createdFromData.push(data);
          return create_mock_agent(
            data.header.id,
            options.agentOptions,
            options.setup,
            data.header.cwd,
            data.header.origin,
          );
        },
      },
      get(name: string) {
        if (name === "sessionData") return sessionDataService as never;
        if (name === "agentDefaultModel") {
          return { provider: "deepseek-gateway", model: "deepseek-chat" } as never;
        }
        return undefined;
      },
      effect() {
        return () => {};
      },
      emit(event: string, ...args: unknown[]) {
        host.emittedEvents.push({ event, args });
      },
      on() {
        return () => {};
      },
    };
  }
}

describe("dsh-swarm end-to-end (plugin UDS + client + QuickJS REPL)", () => {
  const cleanups: Array<() => Promise<void> | void> = [];

  afterEach(async () => {
    while (cleanups.length > 0) {
      await cleanups.pop()!();
    }
  });

  function setup_harness(planResolver: (prompt: string, turnIndex: number) => SimulatedTurnPlan, laneLimits?: { search?: number }) {
    const dir = mkdtempSync(join(tmpdir(), "dsh-swarm-test-"));
    const socketPath = join(dir, "swarm.sock");
    const mockHost = new MockBshHost(planResolver);
    const manager = new SwarmManager(mockHost.create_context(), {
      socketPath,
      laneLimits: { llm: 16, "io-light": 8, search: laneLimits?.search ?? 2, "exec-heavy": 1 },
      ephemeralTtlMs: 60_000,
    });
    const server: SwarmUdsServerHandle = start_swarm_uds_server(socketPath, manager);
    const client = new SwarmClient({ socketPath });

    cleanups.push(async () => {
      server.close();
      await manager.shutdown();
      rmSync(dir, { recursive: true, force: true });
    });

    return { socketPath, mockHost, manager, client };
  }

  test("binds 0600 UDS, uses pure-memory SessionData, non-user source, and returns health/models", async () => {
    const { socketPath, mockHost, client } = setup_harness((prompt) => ({ replyText: `answer:${prompt}` }));

    const mode = statSync(socketPath).mode & 0o777;
    expect(mode).toBe(0o600);

    const health = await client.health();
    expect(health.ok).toBe(true);
    expect(health.lanes.search.limit).toBe(2);

    const models = (await client.models()) as { providers: Array<{ id: string; models: Array<{ id: string }> }> };
    expect(models.providers.map((p) => p.id)).toEqual(["deepseek-gateway", "openai-responses"]);

    const run = (await client.call_method("run", [{ prompt: "hello", ephemeral: true }])) as {
      runId: string;
      status: string;
      text: string;
      usage: { totalTokens: number };
      ephemeral: boolean;
      profile: string;
    };
    expect(run.status).toBe("completed");
    expect(run.text).toBe("answer:hello");
    expect(run.usage.totalTokens).toBe(125);
    expect(run.ephemeral).toBe(true);

    // Verified opt-in ephemeral pure-memory createFromData path (zero persistence) with origin 'side'.
    expect(mockHost.createdFromData.length).toBe(1);
    const memoryData = mockHost.createdFromData[0] as MemorySessionData;
    expect(memoryData).toBeInstanceOf(MemorySessionData);
    expect(memoryData.header.origin).toBe("side");
    expect(mockHost.createdPersisted.length).toBe(0);
    expect(mockHost.receivedSources).toEqual(["dsh-swarm"]);

    // Verified approval/policy=never and sandbox/mode=read-only seeded on session.
    const events = mockHost.appendedEvents.get(`swarm-${run.runId}`) ?? [];
    expect(events.some((e) => e.type === "approval/policy" && e.data.policy === "never")).toBe(true);
    expect(events.some((e) => e.type === "sandbox/mode" && e.data.mode === "read-only")).toBe(true);

    // Hidden swarm sessions are muted for the desktop shell (no completion banner / unread badge).
    const mutes = mockHost.emittedEvents.filter((e) => e.event === "dsp/mute-session");
    expect(mutes.length).toBe(1);
    expect(mutes[0]?.args[0]).toEqual({ sessionId: `swarm-${run.runId}`, muted: true });

    // Plugin-namespaced metadata event carries durable identity distinct from official `side` chats.
    const meta = events.find((e) => e.type === "plugin:dsh-swarm/meta");
    expect(meta?.data.runId).toBe(run.runId);
    expect(meta?.data.profile).toBe(run.profile);
    expect(meta?.data.ephemeral).toBe(true);
    expect(typeof meta?.data.createdAt).toBe("number");
    expect("batchId" in (meta?.data ?? {})).toBe(false);
    expect("label" in (meta?.data ?? {})).toBe(false);
  });

  test("defaults to persisted runs with origin side while visible runs opt out", async () => {
    const { mockHost, client } = setup_harness((prompt) => ({ replyText: `persisted:${prompt}` }));

    // Default is persisted (ephemeral: false) and hidden from desktop list/search via origin 'side'.
    const hidden = (await client.call_method("run", [{ prompt: "hidden-default" }])) as {
      runId: string;
      status: string;
      text: string;
      ephemeral: boolean;
    };
    expect(hidden.status).toBe("completed");
    expect(hidden.text).toBe("persisted:hidden-default");
    expect(hidden.ephemeral).toBe(false);

    // Explicit visible: true omits origin so the session surfaces in the desktop sidebar.
    const visible = (await client.call_method("run", [{ prompt: "shown", visible: true }])) as {
      runId: string;
      status: string;
      text: string;
    };
    expect(visible.status).toBe("completed");
    expect(visible.text).toBe("persisted:shown");

    expect(mockHost.createdFromData.length).toBe(0);
    expect(mockHost.createdPersisted.length).toBe(2);
    expect(mockHost.createdPersisted[0]?.meta?.origin).toBe("side");
    expect(mockHost.createdPersisted[1]?.meta?.origin).toBeUndefined();

    // Default (hidden) runs mute the desktop session shell; visible runs are never muted.
    const mutes = mockHost.emittedEvents.filter((e) => e.event === "dsp/mute-session");
    expect(mutes.map((e) => (e.args[0] as { sessionId: string }).sessionId)).toEqual([`swarm-${hidden.runId}`]);
    expect(mutes[0]?.args[0]).toEqual({ sessionId: `swarm-${hidden.runId}`, muted: true });

    // Both hidden and visible runs still append plugin-namespaced metadata for durable identity.
    for (const run of [hidden, visible]) {
      const meta = (mockHost.appendedEvents.get(`swarm-${run.runId}`) ?? []).find(
        (e) => e.type === "plugin:dsh-swarm/meta",
      );
      expect(meta?.data.runId).toBe(run.runId);
      expect(meta?.data.ephemeral).toBe(false);
      expect(typeof meta?.data.profile).toBe("string");
      expect(typeof meta?.data.createdAt).toBe("number");
    }
  });

  test("supports structured_output validation, retry, and capture", async () => {
    const { client } = setup_harness(() => ({
      steps: [
        {
          // First call has invalid schema (missing score), second call is valid.
          toolCalls: [
            { name: "structured_output", args: { summary: "bad" } },
            { name: "structured_output", args: { summary: "ok", score: 9 } },
          ],
        },
      ],
    }));

    const result = (await client.call_method("run", [
      {
        prompt: "Rate this module",
        schema: {
          type: "object",
          properties: {
            summary: { type: "string" },
            score: { type: "integer", minimum: 1, maximum: 10 },
          },
          required: ["summary", "score"],
          additionalProperties: false,
        },
      },
    ])) as { status: string; structured: unknown };

    expect(result.status).toBe("completed");
    expect(result.structured).toEqual({ summary: "ok", score: 9 });
  });

  test("throttles concurrent grep tool calls via search lane across a parallel batch", async () => {
    const { mockHost, client } = setup_harness(
      (prompt) => ({
        steps: [
          {
            toolCalls: [{ name: "grep", args: { pattern: prompt }, durationMs: 30 }],
            replyText: `found:${prompt}`,
          },
        ],
      }),
      { search: 2 },
    );

    const tasks = Array.from({ length: 6 }, (_, i) => ({
      prompt: `dir_${i}`,
      profile: "readonly" as const,
    }));

    const batch = (await client.call_method("batch", [tasks, { concurrency: 6, label: "audit" }])) as {
      batchId: string;
      runIds: string[];
    };
    expect(batch.runIds.length).toBe(6);

    // Wait with mode='any' first to verify pipelined wakeup, then drain until allDone.
    let after = 0;
    let wokeTimes = 0;
    let finalWait;
    while (true) {
      finalWait = await client.wait_for_event({
        batchId: batch.batchId,
        mode: "any",
        after,
        timeoutMs: 5_000,
      });
      wokeTimes += 1;
      after = finalWait.cursor;
      if (finalWait.allDone) break;
    }

    expect(wokeTimes).toBeGreaterThanOrEqual(1);
    expect(finalWait.runs.every((r) => r.status === "completed")).toBe(true);
    for (const run of finalWait.runs) {
      expect(run.steps).toBeGreaterThanOrEqual(1);
      expect(run.maxSteps).toBeNull();
      expect(run.timeoutMs).toBeNull();
      expect(run.toolCalls).toBe(1);
      expect(run.toolErrors).toBe(0);
      expect(run.lastTool).toBe("grep");
      expect(run.lastToolLane).toBe("search");
      expect(run.waitingLane).toBeNull();
      expect(run.waitingMs).toBeNull();
      expect(typeof run.lastActivityAt).toBe("number");
      expect(typeof run.elapsedMs).toBe("number");
      expect(run.idleMs).toBeNull();
    }
    // 6 agents ran in parallel, but grep lane capped concurrent rg calls to 2!
    expect(mockHost.toolConcurrency.peakGrep).toBeLessThanOrEqual(2);
    expect(mockHost.toolConcurrency.peakGrep).toBeGreaterThanOrEqual(1);

    // Verify readonly whitelist excluded bash/write/subagent/workflow.
    expect(mockHost.restrictions[0]?.allow).toEqual(["read", "read_image", "grep", "glob"]);
  });

  test("enforces maxSteps guard and supports followup, cancel, and dispose", async () => {
    const { mockHost, client } = setup_harness((prompt, turnIndex) => {
      if (prompt === "loop-forever") {
        return {
          steps: Array.from({ length: 5 }, (_, i) => ({
            toolCalls: [{ name: "read", args: { path: `/tmp/${i}` } }],
          })),
        };
      }
      if (prompt === "slow-task") {
        return { delayMs: 2_000, replyText: "never" };
      }
      return { replyText: `turn${turnIndex}:${prompt}` };
    });

    // 1. Optional maxSteps enforcement when explicitly set, and unlimited by default when omitted
    const capped = (await client.call_method("run", [
      { prompt: "loop-forever", profile: "readonly", maxSteps: 2 },
    ])) as { status: string; error: string; steps: number; maxSteps: number | null; toolCalls: number };
    expect(capped.status).toBe("failed");
    expect(capped.error).toContain("maxSteps");
    expect(capped.steps).toBeLessThanOrEqual(2);
    expect(capped.maxSteps).toBe(2);
    expect(capped.toolCalls).toBeGreaterThanOrEqual(1);

    const uncapped = (await client.call_method("run", [
      { prompt: "loop-forever", profile: "readonly" },
    ])) as { status: string; steps: number; maxSteps: number | null; toolCalls: number; lastTool: string | null };
    expect(uncapped.status).toBe("completed");
    expect(uncapped.maxSteps).toBeNull();
    expect(uncapped.steps).toBe(5);
    expect(uncapped.toolCalls).toBe(5);
    expect(uncapped.lastTool).toBe("read");

    // 2. Followup turn on non-disposed run
    const first = (await client.call_method("run", [{ prompt: "hello" }])) as { runId: string; text: string };
    expect(first.text).toBe("turn1:hello");
    await client.call_method("send", [first.runId, "follow up"]);
    const waited = await client.wait_for_event({ ids: [first.runId], mode: "all", timeoutMs: 5_000 });
    expect(waited.runs[0]?.text).toBe("turn2:follow up");

    await client.call_method("dispose", [first.runId]);
    expect(mockHost.disposedCount).toBeGreaterThanOrEqual(1);

    // 3. Inspect live timing on slow run, then cancel
    const slow = (await client.call_method("spawn", [{ prompt: "slow-task" }])) as { runId: string };
    await delay(25);
    const slowMid = (await client.call_method("result", [slow.runId])) as {
      status: string;
      timeoutMs: number | null;
      elapsedMs: number | null;
      idleMs: number | null;
      waitingLane: string | null;
      waitingMs: number | null;
    };
    expect(slowMid.status).toBe("running");
    expect(slowMid.timeoutMs).toBeNull();
    expect(typeof slowMid.elapsedMs).toBe("number");
    expect(slowMid.elapsedMs!).toBeGreaterThanOrEqual(10);
    expect(typeof slowMid.idleMs).toBe("number");
    expect(slowMid.waitingLane).toBeNull();
    expect(slowMid.waitingMs).toBeNull();

    await client.call_method("cancel", [slow.runId, "stop now"]);
    const slowAfter = (await client.call_method("result", [slow.runId])) as {
      status: string;
      error: string;
      idleMs: number | null;
    };
    expect(slowAfter.status).toBe("cancelled");
    expect(slowAfter.error).toBe("stop now");
    expect(slowAfter.idleMs).toBeNull();
  });

  test("clear_disposed_history drops disposed runs and empty batches while retaining live history", async () => {
    const { manager, client } = setup_harness((prompt) => ({ replyText: `done:${prompt}` }));

    const kept_standalone = (await client.call_method("run", [{ prompt: "keep-standalone" }])) as {
      runId: string;
      status: string;
    };
    expect(kept_standalone.status).toBe("completed");

    const disposed_standalone = (await client.call_method("run", [{ prompt: "drop-standalone" }])) as {
      runId: string;
      status: string;
    };
    expect(disposed_standalone.status).toBe("completed");
    await manager.dispose({ runId: disposed_standalone.runId });

    // A batch whose runs are all disposed becomes empty and is removed with them.
    const emptied_batch = (await client.call_method("batch", [
      [{ prompt: "b1" }, { prompt: "b2" }],
      { concurrency: 2 },
    ])) as { batchId: string; runIds: string[] };
    expect(emptied_batch.runIds.length).toBe(2);
    const emptied_wait = await client.wait_for_event({ batchId: emptied_batch.batchId, mode: "all", timeoutMs: 5_000 });
    expect(emptied_wait.runs.every((r) => r.status === "completed")).toBe(true);
    await manager.dispose({ batchId: emptied_batch.batchId });

    // A batch with undisposed runs is retained untouched.
    const kept_batch = (await client.call_method("batch", [
      [{ prompt: "k1" }, { prompt: "k2" }],
      { concurrency: 2 },
    ])) as { batchId: string; runIds: string[] };
    const kept_wait = await client.wait_for_event({ batchId: kept_batch.batchId, mode: "all", timeoutMs: 5_000 });
    expect(kept_wait.runs.every((r) => r.status === "completed")).toBe(true);

    const cleared = manager.clear_disposed_history();
    expect([...cleared.clearedRunIds].sort()).toEqual(
      [disposed_standalone.runId, ...emptied_batch.runIds].sort(),
    );
    expect(cleared.clearedBatchIds).toEqual([emptied_batch.batchId]);

    const after = manager.get_observatory_snapshot();
    expect(after.standaloneRuns.map((run) => run.runId)).toEqual([kept_standalone.runId]);
    expect(after.batches.map((batch) => batch.batchId)).toEqual([kept_batch.batchId]);
    expect(after.batches[0]?.runs.map((run) => run.runId)).toEqual(kept_batch.runIds);
    expect(after.trackedRuns).toBe(3);
    expect(after.trackedBatches).toBe(1);

    // Idempotent once the disposed history is gone.
    expect(manager.clear_disposed_history()).toEqual({ clearedRunIds: [], clearedBatchIds: [] });
  });

  test("executes multi-step swarm orchestration through QuickJS-WASI REPL with persistent bindings", async () => {
    const { client } = setup_harness((prompt) => ({ replyText: prompt.toUpperCase() }));
    const repl = await open_swarm_repl(client, { timeoutMs: 5_000 });
    cleanups.push(() => repl.close());

    const batchId = await repl.evaluate(`
      const b = await swarm.batch([
        { prompt: "alpha" },
        { prompt: "beta" },
        { prompt: "gamma" },
      ], { concurrency: 3 });
      b.batchId;
    `);
    expect(typeof batchId).toBe("string");

    const aggregated = await repl.evaluate(`
      const w = await swarm.wait({ batchId: b.batchId, mode: "all", timeoutMs: 5000 });
      await swarm.dispose(b.batchId);
      w.runs.map(r => r.text).sort();
    `);
    expect(aggregated).toEqual(["ALPHA", "BETA", "GAMMA"]);
  });

  test("leaves maxSteps and timeoutMs uncapped by default while honoring explicit overrides", () => {
    // Persisted by default (ephemeral opt-in stays false unless requested).
    const pure = create_run_input.parse({ prompt: "pure" });
    const audit = create_run_input.parse({ prompt: "audit", profile: "readonly" });
    const edit = create_run_input.parse({ prompt: "edit", profile: "workspace" });

    expect(pure.ephemeral).toBe(false);
    expect(pure.maxSteps).toBeUndefined();
    expect(pure.timeoutMs).toBeUndefined();

    expect(audit.maxSteps).toBeUndefined();
    expect(audit.timeoutMs).toBeUndefined();

    expect(edit.maxSteps).toBeUndefined();
    expect(edit.timeoutMs).toBeUndefined();

    expect(create_run_input.parse({ prompt: "explicit", profile: "workspace", maxSteps: 500 }).maxSteps).toBe(500);
    expect(
      create_run_input.parse({ prompt: "long", profile: "workspace", timeoutMs: 3_600_000 }).timeoutMs,
    ).toBe(3_600_000);
    expect(() => create_run_input.parse({ prompt: "non-positive", maxSteps: 0 })).toThrow();
    expect(() => create_run_input.parse({ prompt: "too-short", timeoutMs: 999 })).toThrow();
  });
});

describe("MemorySessionData", () => {
  test("close() deterministically releases stored in-memory events", async () => {
    const stubService = {
      getState: () => undefined,
      getStates: () => ({ asOfSeq: -1, states: {}, meta: {} }),
    };
    const data = new MemorySessionData("swarm-close-test", stubService as never, { origin: "side" });
    const now = Date.now();
    const events: HostSessionEvent[] = [
      { type: "approval/policy", seq: 1, time: now, data: { policy: "never", source: "delegation" } },
      { type: "sandbox/mode", seq: 2, time: now, data: { mode: "read-only", source: "delegation" } },
      {
        type: "plugin:dsh-swarm/meta",
        seq: 3,
        time: now,
        data: { runId: "run_unit", profile: "none", ephemeral: true, createdAt: now },
      },
    ];
    data.append(events);
    expect(data.seq).toBe(3);
    expect(data.isEmpty).toBe(false);
    expect(data.snapshotEvents().length).toBe(3);

    await data.close();

    expect(data.seq).toBe(0);
    expect(data.isEmpty).toBe(true);
    expect(data.snapshotEvents()).toEqual([]);
    expect(data.eventAt(0)).toBeUndefined();
  });
});
