import { scopeOf, type ScopeKey } from "@deepseek-ai/dsh-scope";
import {
  Config,
  PtcToolRegistry,
  type ToolDefinitionLike,
  type ToolRegistrySourceLike,
} from "@deepseek-ai/dsh-tool-registry-ptc";

export { Config };
export const name = "dsh-swarm-ptc-registry";
export const inject = ["tools", "systemPrompt", "ptcRuntime"] as const;

const WORKER_TOOLS = new Set([
  "read",
  "read_image",
  "glob",
  "grep",
  "write",
  "edit",
  "apply_patch",
  "str_replace_editor",
  "bash",
  "pwsh",
  "web_fetch",
  "web_search",
]);

/**
 * Restricted PTC root for `swarm-ptc-bun`: filters both `get()` and `getAll()` so
 * agent-scoped registrations (such as desktop `cua_run_code` or forged local tools)
 * cannot leak into the worker SDK or become callable inside `run_code`.
 * Permits only preset-owned worker tools plus an explicitly agent-registered `structured_output`.
 */
class SwarmWorkerPtcRegistry extends PtcToolRegistry {
  constructor(ctx: unknown, config: unknown, private readonly presetScope: ScopeKey) {
    super(ctx, { name: "run_code", host: "bound", config });
  }

  override include(source: ToolRegistrySourceLike): () => void {
    const allowed = (tool: ToolDefinitionLike, viewer?: ScopeKey): boolean => {
      if (tool.name === "structured_output") {
        return Boolean(viewer) && !source.get(tool.name, this.presetScope);
      }
      return WORKER_TOOLS.has(tool.name) && source.get(tool.name, this.presetScope) === tool;
    };

    return super.include({
      get: (name, viewer) => {
        const tool = source.get(name, viewer);
        return tool && allowed(tool, viewer) ? tool : undefined;
      },
      getAll: (viewer) => source.getAll(viewer).filter((tool) => allowed(tool, viewer)),
    });
  }
}

export function apply(ctx: unknown, config: unknown): void {
  const presetScope = scopeOf(ctx);
  if (!presetScope) {
    throw new Error("dsh-swarm-plugin/ptc-registry requires an isolated agent preset scope.");
  }
  new SwarmWorkerPtcRegistry(ctx, config, presetScope).mountRoot();
}
