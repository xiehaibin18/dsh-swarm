import { error_message, wait_input } from "@herbin/dsh-swarm-protocol";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { z } from "zod";
import { SwarmClient } from "./client.ts";
import { open_swarm_repl } from "./repl.ts";

const client = new SwarmClient();
const repl = await open_swarm_repl(client);

const server = new McpServer({ name: "dsh-swarm-mcp", version: "0.1.0" });

server.registerTool(
  "js",
  {
    description:
      "Persistent JavaScript REPL for local DSH/BSH swarm orchestration. Start with await swarm.help(). Each call returns the last expression. Bindings persist until the connection closes or a 45 s evaluationTimeout resets them. For long runs or batches, call swarm.spawn / swarm.batch and observe via wait_for_event. Use swarm only; no filesystem, shell or imports.",
    inputSchema: {
      code: z.string().min(1).max(64_000),
    },
  },
  async ({ code }) => {
    try {
      const value = await repl.evaluate(code);
      const text = typeof value === "string" ? value : (JSON.stringify(value, null, 2) ?? "undefined");
      return { content: [{ type: "text", text }] };
    } catch (error) {
      return { isError: true, content: [{ type: "text", text: error_message(error) }] };
    }
  },
);

server.registerTool(
  "wait_for_event",
  {
    description:
      "Wait outside js for one or more swarm runIds or a batchId. Supports mode='any' (wake as each run completes for pipelined aggregation) or mode='all' (wake when every target run is terminal). Optionally set wakeOn to ['tool_started', 'tool_finished']. Follow nextCall.arguments to continue waiting. Default 50 s, maximum 30 min.",
    inputSchema: wait_input,
    annotations: { readOnlyHint: true },
  },
  async (input, { signal }) => {
    try {
      const result = await client.wait_for_event(input, signal);
      return {
        content: [{ type: "text", text: JSON.stringify(result) }],
        structuredContent: result,
      };
    } catch (error) {
      return { isError: true, content: [{ type: "text", text: error_message(error) }] };
    }
  },
);

server.server.onclose = () => {
  repl.close();
};

await server.connect(new StdioServerTransport());
process.stdin.once("end", () => {
  void server.close();
});
