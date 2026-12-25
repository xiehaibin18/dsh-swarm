import type { HostAgentContext, HostToolDefinition, HostToolExecution, HostToolExecutionResult, HostToolRunContext } from "./host-types.ts";
import { validate_json_schema } from "./json-schema.ts";

export const STRUCTURED_OUTPUT_TOOL = "structured_output";

export const STRUCTURED_OUTPUT_INSTRUCTION =
  "When you have your final answer, you MUST report it by calling the " +
  `\`${STRUCTURED_OUTPUT_TOOL}\` tool with arguments matching its parameter schema exactly. ` +
  "Do not finish with a plain text answer: only the tool call counts as your result.";

export const PTC_STRUCTURED_OUTPUT_INSTRUCTION =
  "When you have your final answer, you MUST report it by calling " +
  `\`await tools.${STRUCTURED_OUTPUT_TOOL}(args)\` inside \`run_code\` with arguments matching its parameter schema exactly. ` +
  `Do not finish with a plain text answer: only the \`tools.${STRUCTURED_OUTPUT_TOOL}\` call counts as your result.`;

export function build_structured_output_instruction(ptcMode: boolean): string {
  return ptcMode ? PTC_STRUCTURED_OUTPUT_INSTRUCTION : STRUCTURED_OUTPUT_INSTRUCTION;
}

export interface AttachStructuredOutputOptions {
  readonly ptcMode?: boolean;
}

export interface StructuredOutputHandle {
  readonly toolDefinition: HostToolDefinition;
  captured(): { readonly value: unknown } | undefined;
}

class StructuredArgsError extends Error {
  readonly code = "INVALID_ARGS";
  constructor(violations: readonly string[]) {
    super(`Invalid structured_output arguments: ${violations.join("; ")}`);
    this.name = "ToolArgsError";
  }
}

/**
 * Attach a scoped `structured_output` tool, prompt instruction, and terminal guard
 * to a single swarm agent (mirrors BSH's `dsh-subagent/src/structured.ts`).
 */
export function attach_structured_output(
  agentCtx: HostAgentContext,
  schema: Record<string, unknown>,
  options: AttachStructuredOutputOptions = {},
): StructuredOutputHandle {
  const staged = new Map<HostToolExecution, { readonly value: unknown }>();
  let captured: { readonly value: unknown } | undefined;
  const instruction = build_structured_output_instruction(Boolean(options.ptcMode));

  const toolDefinition: HostToolDefinition = {
    name: STRUCTURED_OUTPUT_TOOL,
    description:
      "Report your final structured result. Call this exactly once when your answer is complete; " +
      "the arguments must match this tool's parameter schema exactly.",
    parameters: { ...schema },
    host: "independent",
    output: {
      schema: {
        type: "object",
        properties: { recorded: { type: "boolean", const: true } },
        required: ["recorded"],
        additionalProperties: false,
      },
      render: () => [{ type: "text", text: "Structured output recorded." }],
    },
    execute(args: unknown, exec: HostToolRunContext): Promise<{ readonly recorded: true }> {
      const violations = validate_json_schema(schema, args);
      if (violations.length > 0) {
        return Promise.reject(new StructuredArgsError(violations));
      }
      staged.set(exec, { value: args });
      exec.concludeTurn();
      return Promise.resolve({ recorded: true });
    },
  };

  agentCtx.tools.register(toolDefinition);

  const order = agentCtx.systemPrompt.getSectionOrder?.("STRUCTURED_OUTPUT") ?? 9500;
  agentCtx.systemPrompt.section({
    name: `tool:${STRUCTURED_OUTPUT_TOOL}`,
    order,
    text: instruction,
    interpolate: false,
  });

  agentCtx.tools.guard((exec) => {
    if (captured !== undefined) {
      return "Structured output has already been recorded; no further tool calls are allowed.";
    }
    if (exec.name === STRUCTURED_OUTPUT_TOOL && staged.size > 0) {
      return "A structured_output call is already staged in this step.";
    }
    return undefined;
  });

  agentCtx.on("tools/result", (exec: HostToolExecution, result: HostToolExecutionResult) => {
    const entry = staged.get(exec);
    if (!entry) return;
    staged.delete(exec);
    if (!result?.isError) {
      captured = entry;
    }
  });

  return {
    toolDefinition,
    captured: () => captured,
  };
}
