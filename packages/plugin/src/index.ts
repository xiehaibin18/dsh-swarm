import { homedir } from "node:os";
import { join } from "node:path";
import { DEFAULT_SOCKET_RELATIVE_PATH } from "@herbin/dsh-swarm-protocol";
import type { HostContext } from "./host-types.ts";
import type { LaneLimits } from "./lanes.ts";
import { SwarmManager } from "./runner.ts";
import { start_swarm_uds_server } from "./server.ts";

export interface SwarmPluginConfig {
  readonly socketPath?: string;
  readonly laneLimits?: Partial<LaneLimits>;
  readonly ephemeralTtlMs?: number;
  readonly queueTimeoutMs?: number;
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
  });

  ctx.effect(() => {
    const serverHandle = start_swarm_uds_server(socketPath, manager);
    ctx.logger?.info(`dsh-swarm listening on unix://${socketPath}`);

    return async () => {
      serverHandle.close();
      await manager.shutdown();
    };
  }, "dsh-swarm: uds server");
}
