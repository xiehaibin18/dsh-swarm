import type { IncomingMessage, ServerResponse } from "node:http";

export interface HostSessionHeader {
  readonly version: 4;
  readonly id: string;
  readonly createdAt: number;
  readonly cwd?: string;
  readonly parentSession?: string;
  readonly isSeeded: boolean;
  readonly origin?: "subagent" | "side" | "rewind";
  readonly delegationDepth?: number;
  readonly agentPreset?: string;
}

export interface HostSessionEvent {
  readonly type: string;
  readonly seq: number;
  readonly time: number;
  readonly data: Record<string, unknown>;
}

export interface HostSessionDataService {
  getState(data: HostReadonlySessionData, key: string): unknown;
  getStates(data: HostReadonlySessionData, keys?: readonly string[] | ReadonlySet<string>): unknown;
}

export interface HostReadonlySessionData {
  readonly header: HostSessionHeader;
  readonly inheritedEventCount: number;
  readonly seq: number;
  readonly isEmpty: boolean;
  readEvents(fromSeq?: number, toSeqExclusive?: number): Promise<readonly HostSessionEvent[]>;
  eventAt(seq: number): HostSessionEvent | undefined;
  snapshotEvents(fromSeq?: number, toSeqExclusive?: number): readonly HostSessionEvent[];
  readonlyView(): HostReadonlySessionData;
  getState(key: string): unknown;
  getStates(keys?: readonly string[] | ReadonlySet<string>): unknown;
  fork(childId: string, options: unknown): Promise<HostSessionData>;
}

export interface HostSessionData extends HostReadonlySessionData {
  append(events: readonly HostSessionEvent[]): void;
  flush(): Promise<void>;
  close(): Promise<void>;
}

export interface HostSession {
  readonly id: string;
  readonly header: HostSessionHeader;
  append(type: string, data: Record<string, unknown>): unknown;
}

export interface HostContentBlock {
  readonly type: string;
  readonly text?: string;
  readonly [key: string]: unknown;
}

export interface HostUserMessage {
  readonly id: string;
  readonly role: "user";
  readonly content: readonly HostContentBlock[];
  readonly source: { readonly kind: string; readonly [key: string]: unknown };
}

export interface HostAgentOptions {
  readonly provider?: string;
  readonly model?: string;
  readonly reasoningEffort?: string;
  readonly maxTokens?: number;
}

export type HostCancelCause =
  | { readonly kind: "user" }
  | { readonly kind: "parent" }
  | { readonly kind: "hook"; readonly reason: string }
  | { readonly kind: "disposed" };

export interface HostToolExecution {
  readonly name: string;
  readonly callId?: string;
  readonly args?: unknown;
  readonly agent?: HostAgent;
  readonly parent?: { readonly token: unknown };
  readonly signal?: AbortSignal;
}

export interface HostToolDispatchExecution extends HostToolExecution {
  signal: AbortSignal;
}

export interface HostToolRunContext extends HostToolExecution {
  readonly signal: AbortSignal;
  concludeTurn(): void;
}

export interface HostToolExecutionResult {
  readonly isError?: boolean;
  readonly content?: readonly HostContentBlock[];
  readonly value?: unknown;
  readonly error?: { readonly message?: string; readonly info?: { readonly name?: string; readonly code?: string } };
}

export interface HostToolCallView {
  readonly card: "generic";
  readonly title: string;
  readonly kind?: "read" | "edit" | "delete" | "move" | "search" | "execute" | "fetch" | "other";
  readonly rawInput?: unknown;
  readonly content?: readonly HostContentBlock[];
}

export interface HostToolDefinition {
  readonly name: string;
  readonly description: string;
  readonly parameters: Record<string, unknown>;
  readonly host?: "bound" | "explicit" | "independent";
  readonly output?: {
    readonly schema: Record<string, unknown>;
    readonly render: (args: unknown, value: unknown) => readonly HostContentBlock[];
  };
  isConcurrencySafe?(args: unknown): boolean;
  presentCall?(args: unknown): HostToolCallView | undefined;
  execute(args: unknown, exec: HostToolRunContext): Promise<unknown>;
}

export interface HostToolEntry {
  readonly name: string;
}

export interface HostToolRegistrySource {
  get(name: string, scope?: unknown): HostToolEntry | undefined;
  getAll(scope?: unknown): readonly HostToolEntry[];
}

export interface HostToolRegistry {
  register(tool: HostToolEntry): () => void;
  include(source: HostToolRegistrySource): () => void;
  get(name: string, scope?: unknown): HostToolEntry | undefined;
  getAll(scope?: unknown): readonly HostToolEntry[];
}

export interface HostToolsService {
  register(tool: HostToolDefinition): () => void;
  restrict(filter: { readonly allow?: readonly string[]; readonly deny?: readonly string[] }): () => void;
  guard(
    guard: (exec: HostToolExecution) => string | undefined | { readonly reason: string; readonly info?: unknown },
  ): () => void;
  getAll?(scope?: unknown): readonly HostToolEntry[];
  getRegistration?(name: string, scope?: unknown): HostToolEntry | undefined;
  setRoot?(registry: HostToolRegistry): () => void;
}

export interface HostPtcRuntime {
  readonly language?: string;
  readonly executionInstructions?: string;
  release?(owner: unknown): Promise<void>;
  workerStats?(): { readonly total?: number; readonly idle?: number; readonly busy?: number };
}

export interface HostPromptSectionEntry {
  readonly name: string;
  readonly order: number;
  readonly text: string;
  readonly [key: string]: unknown;
}

export interface HostPromptAssembly {
  readonly sections: readonly HostPromptSectionEntry[];
  readonly contexts: readonly unknown[];
  readonly variables: Record<string, string | undefined>;
}

export interface HostSystemPromptService {
  section(entry: {
    readonly name: string;
    readonly order: number;
    readonly text: string | (() => string);
    readonly complete?: boolean;
    readonly interpolate?: boolean;
  }): () => void;
  suppressRuntimeContext?(): () => void;
  getSectionOrder?(name: string): number;
}

export interface HostAgentContext {
  readonly tools: HostToolsService;
  readonly systemPrompt: HostSystemPromptService;
  get<T = unknown>(name: string): T | undefined;
  on(event: string, listener: (...args: any[]) => any, options?: unknown): () => void;
}

export interface HostAgent {
  readonly id: string;
  readonly session: HostSession;
  readonly ctx: HostAgentContext;
  readonly status: "idle" | "running";
  readonly options: HostAgentOptions;
  readonly inbox?: {
    readonly nextTurn: readonly unknown[];
    readonly nextStep: readonly unknown[];
  };
  followup(message: HostUserMessage): void;
  steer(message: HostUserMessage): void;
  cancel(cause: HostCancelCause, options?: { readonly keepInbox?: boolean }): void;
  whenIdle(): Promise<void>;
}

export interface HostAgentHandle {
  readonly agent: HostAgent;
  dispose(): Promise<void>;
}

export interface HostCreateAgentOptions {
  readonly sessionId: string;
  readonly meta?: {
    readonly cwd?: string;
    readonly parentSession?: string;
    readonly isSeeded?: boolean;
    readonly origin?: "subagent" | "side" | "rewind";
    readonly delegationDepth?: number;
    readonly agentPreset?: string;
  };
  readonly agentOptions?: HostAgentOptions;
  readonly signal?: AbortSignal;
  readonly setup?: (agentCtx: HostAgentContext, agent: HostAgent) => void | Promise<void>;
}

export interface HostCreateAgentFromDataOptions {
  readonly agentOptions?: HostAgentOptions;
  readonly signal?: AbortSignal;
  readonly setup?: (agentCtx: HostAgentContext, agent: HostAgent) => void | Promise<void>;
}

export interface HostAgentRegistry {
  create(options: HostCreateAgentOptions): Promise<HostAgentHandle>;
  createFromData?(data: HostSessionData, options: HostCreateAgentFromDataOptions): Promise<HostAgentHandle>;
  get?(id: string): HostAgent | undefined;
}

export interface HostLlmProviderInfo {
  readonly id: string;
  readonly name?: string;
  readonly displayName?: string;
  readonly [key: string]: unknown;
}

export interface HostLlmModelInfo {
  readonly id: string;
  readonly name?: string;
  readonly contextWindow?: number;
  readonly maxOutputTokens?: number;
  readonly [key: string]: unknown;
}

export interface HostLlmService {
  listProviders(): readonly HostLlmProviderInfo[];
  listModels(provider: string): Promise<readonly HostLlmModelInfo[]>;
  getProviderOrder?(): readonly string[];
}

export interface HostDefaultModelService {
  get?(): { readonly provider?: string; readonly model?: string } | undefined;
  current?(): { readonly provider?: string; readonly model?: string } | undefined;
  readonly provider?: string;
  readonly model?: string;
}

export interface HostAgentPresetInfo {
  readonly id: string;
  readonly name?: string;
  readonly description?: string;
  readonly broken?: string;
}

export interface HostAgentPresetsService {
  mount(agentCtx: HostAgentContext, presetId?: string): Promise<unknown>;
  list?(): Promise<readonly HostAgentPresetInfo[]>;
  resolve?(presetId?: string): Promise<HostAgentPresetInfo>;
  serviceFor?<T = unknown>(agent: { readonly ctx: HostAgentContext }, name: string): T | undefined;
}

export interface HostLogger {
  info(message: string, ...args: unknown[]): void;
  warn(message: string, ...args: unknown[]): void;
  error(message: string, ...args: unknown[]): void;
}

export interface HostPeer {
  readonly id?: string;
  readonly principal?: { readonly kind?: string };
}

export interface HostWebServerRoute {
  readonly kind: "exact" | "prefix";
  readonly path: string;
  readonly auth: "required" | "anonymous" | "deny";
  readonly handler: (req: IncomingMessage, res: ServerResponse, peer?: HostPeer) => void | Promise<void>;
}

export interface HostWebServer {
  register(route: HostWebServerRoute): () => void;
}

export interface HostContext {
  readonly agents: HostAgentRegistry;
  readonly llm: HostLlmService;
  readonly tools?: HostToolsService;
  readonly sessionData?: HostSessionDataService;
  readonly logger?: HostLogger;
  readonly webServer?: HostWebServer;
  get<T = unknown>(name: string): T | undefined;
  effect(callback: () => void | (() => void | Promise<void>), label?: string): () => void;
  emit?(event: string, ...args: unknown[]): void;
  inject?(deps: readonly string[], callback: (ctx: HostContext) => void | (() => void | Promise<void>)): () => void;
  on(event: string, listener: (...args: any[]) => any, options?: unknown): () => void;
}
