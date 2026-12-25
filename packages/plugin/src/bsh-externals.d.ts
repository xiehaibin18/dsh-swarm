// Ambient declarations for BSH host externals resolved at runtime inside the BSH AOT host.
// Keeps `dsh-swarm` standalone for typechecking and unit tests without linking BSH node_modules.

declare module "@deepseek-ai/dsh-scope" {
  export type ScopeKey = object;
  export function scopeOf(ctx: unknown): ScopeKey | undefined;
}

declare module "@deepseek-ai/dsh-tool-registry-ptc" {
  export const Config: unknown;
  export interface ToolDefinitionLike {
    readonly name: string;
    readonly [key: string]: unknown;
  }
  export interface ToolRegistrySourceLike {
    get(name: string, scope?: object): ToolDefinitionLike | undefined;
    getAll(scope?: object): readonly ToolDefinitionLike[];
  }
  export class PtcToolRegistry {
    constructor(
      ctx: unknown,
      options: { readonly name: string; readonly host?: string; readonly config?: unknown },
    );
    include(source: ToolRegistrySourceLike): () => void;
    mountRoot(): () => void;
  }
}
