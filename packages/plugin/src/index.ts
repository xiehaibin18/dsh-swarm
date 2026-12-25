import { homedir } from "node:os";
import { join } from "node:path";
import { DEFAULT_SOCKET_RELATIVE_PATH } from "@herbin/dsh-swarm-protocol";
import { register_admin_routes } from "./admin-routes.ts";
import type { HostContext } from "./host-types.ts";
import type { LaneLimits } from "./lanes.ts";
import { register_native_swarm_tools } from "./native-tools.ts";
import { SwarmManager } from "./runner.ts";
import type { RuntimePresetOverrides } from "./runtimes.ts";
import { start_swarm_uds_server } from "./server.ts";

export interface SwarmPluginConfig {
  readonly socketPath?: string;
  readonly laneLimits?: Partial<LaneLimits>;
  readonly ephemeralTtlMs?: number;
  readonly queueTimeoutMs?: number;
  readonly runtimePresets?: RuntimePresetOverrides;
}

export const name = "dsh-swarm";
export const inject = ["agents", "llm", "tools", "systemPrompt", "sessionData"] as const;

export function apply(ctx: HostContext, config: SwarmPluginConfig = {}): void {
  const socketPath =
    config.socketPath ||
    process.env.DSH_SWARM_SOCKET ||
    join(homedir(), DEFAULT_SOCKET_RELATIVE_PATH);

  const manager = new SwarmManager(ctx, {
    socketPath,
    laneLimits: config.laneLimits,
    ephemeralTtlMs: config.ephemeralTtlMs,
    queueTimeoutMs: config.queueTimeoutMs,
    runtimePresets: config.runtimePresets,
  });

  ctx.effect(() => {
    const serverHandle = start_swarm_uds_server(socketPath, manager);
    manager.set_listening(true);
    ctx.logger?.info(`dsh-swarm listening on unix://${socketPath}`);

    return async () => {
      serverHandle.close();
      manager.set_listening(false);
      await manager.shutdown();
    };
  }, "dsh-swarm: uds server");

  ctx.effect(() => register_native_swarm_tools(ctx, manager), "dsh-swarm: native tools");

  ctx.inject?.(["webServer"], (webCtx) => {
    if (!webCtx.webServer) return;
    webCtx.effect(() => register_admin_routes(webCtx.webServer!, manager), "dsh-swarm: admin routes");
  });
}
