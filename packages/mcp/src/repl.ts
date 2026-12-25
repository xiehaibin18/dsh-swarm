import { MCP_SWARM_TOOL_NAMES } from "@herbin/dsh-swarm-protocol";
import {
  open_swarm_repl as open_shared_swarm_repl,
  type SwarmReplHandle,
  type SwarmReplOptions,
} from "@herbin/dsh-swarm-repl";
import type { SwarmClient } from "./client.ts";

export type { SwarmReplEvaluation, SwarmReplHandle, SwarmReplOptions } from "@herbin/dsh-swarm-repl";

export function open_swarm_repl(
  client: SwarmClient,
  options: SwarmReplOptions = {},
): Promise<SwarmReplHandle> {
  return open_shared_swarm_repl(
    (method, args) => client.call_method(method, args),
    {
      toolNames: MCP_SWARM_TOOL_NAMES,
      ...options,
    },
  );
}
