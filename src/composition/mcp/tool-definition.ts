import type { ZodType } from "zod";
import type { ActionPreview } from "@/lib/agent/types";
import type { McpToolDescriptor } from "@/modules/platform/infra/registries/mcp-server";

export interface McpToolContext {
  locals: unknown;
}

export interface McpToolDefinition<I = unknown> extends Omit<McpToolDescriptor, "inputSchema"> {
  inputSchema: ZodType<I>;
  respectsFunnelVisibility?: boolean;
  // Hides the tool from every surface (MCP, REST, the assistant) while it returns false or throws.
  isAvailable?: () => boolean | Promise<boolean>;
  handler(input: I, ctx: McpToolContext): Promise<unknown>;
  preview?(input: I, ctx: McpToolContext): Promise<ActionPreview>;
}

// Tool handlers are heterogeneous by construction, so the collection type erases the
// input parameter. InvokeMcpToolService validates against inputSchema before dispatch.
export type AnyMcpToolDefinition = McpToolDefinition<any>;

export async function isToolAvailable(definition: Pick<AnyMcpToolDefinition, "isAvailable">): Promise<boolean> {
  try {
    return (await definition.isAvailable?.()) ?? true;
  } catch {
    return false;
  }
}

export async function filterAvailableTools<T extends Pick<AnyMcpToolDefinition, "isAvailable">>(definitions: T[]): Promise<T[]> {
  const flags = await Promise.all(definitions.map(isToolAvailable));
  return definitions.filter((_, i) => flags[i]);
}
