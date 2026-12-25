import { makePluginRuntime } from "@/composition/plugin-runtime";
import { activePluginAgentTools } from "@/lib/agent/tool-names";
import { featureGrantKey, pluginToolName } from "@/lib/plugins/agent-tool-name";
import { REST_ROUTES, type RestRoute } from "./rest-routes";
import type { AnyMcpToolDefinition } from "./tool-definition";
import { allToolDefinitions } from "./tools";

export interface ApiToolDefinition extends AnyMcpToolDefinition {
  rest: RestRoute | null;
}

// Every tool an API key can reach: the core table plus the plugin tools that declare a REST address.
export function apiToolDefinitions(userId: string): ApiToolDefinition[] {
  const core = allToolDefinitions().map((def) => ({ ...def, rest: REST_ROUTES[def.name] ?? null }));
  const plugins = activePluginAgentTools().flatMap(({ pluginName, tool }) => {
    if (!tool.rest) return [];
    return [
      {
        name: pluginToolName(pluginName, tool.name),
        title: tool.title,
        description: tool.description,
        requiredFeature: featureGrantKey(tool.requiredFeature),
        writeAccess: !!tool.writeAccess,
        inputSchema: tool.inputSchema,
        rest: tool.rest,
        handler: (input: unknown, { locals }: { locals: unknown }) =>
          tool.handler(input, { runtime: makePluginRuntime(pluginName, locals as never), userId }),
      },
    ];
  });
  return [...core, ...plugins];
}
