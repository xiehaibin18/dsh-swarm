import {
  build_js_tool_description,
  build_wait_tool_description,
  error_message,
  MCP_SWARM_TOOL_NAMES,
  wait_input,
} from "@herbin/dsh-swarm-protocol";
import { format_repl_value } from "@herbin/dsh-swarm-repl";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { z } from "zod";
import { SwarmClient } from "./client.ts";
import { open_swarm_repl } from "./repl.ts";

const client = new SwarmClient();
const repl = await open_swarm_repl(client);

const server = new McpServer({ name: "dsh-swarm-mcp", version: "0.1.0" });

server.registerTool(
  MCP_SWARM_TOOL_NAMES.js,
  {
    description: build_js_tool_description(MCP_SWARM_TOOL_NAMES),
    inputSchema: {
      code: z.string().min(1).max(64_000),
    },
  },
  async ({ code }) => {
    try {
      const { value, notes } = await repl.evaluate_with_notes(code);
      const content = [
        { type: "text" as const, text: format_repl_value(value) },
        ...notes.map((note) => ({ type: "text" as const, text: note })),
      ];
      return { content };
    } catch (error) {
      return { isError: true, content: [{ type: "text", text: error_message(error) }] };
    }
  },
);

server.registerTool(
  MCP_SWARM_TOOL_NAMES.wait,
  {
    description: build_wait_tool_description(MCP_SWARM_TOOL_NAMES),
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
