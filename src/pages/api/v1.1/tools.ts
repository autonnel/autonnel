import type { APIRoute } from 'astro';
import { z } from 'zod';
import { withApiPrincipal } from '@/composition/external-auth';
import { apiToolDefinitions } from '@/composition/mcp/plugin-tools';
import { filterAvailableTools } from '@/composition/mcp/tool-definition';
import { knownAgentToolNames } from '@/lib/agent/tool-names';
import { getAgentAccess, composeToolDescription } from '@/lib/agent-access/config';

export const GET: APIRoute = (context) =>
  withApiPrincipal(context, async (principal) => {
    const definitions = await filterAvailableTools(apiToolDefinitions(principal.userId));
    const access = await getAgentAccess(knownAgentToolNames());
    const tools = definitions.map((t) => ({
      name: t.name,
      title: t.title,
      description: composeToolDescription(t.description, access.toolNotes[t.name]),
      method: t.rest?.method ?? null,
      path: t.rest?.path ?? null,
      writeAccess: t.writeAccess,
      requiredFeature: t.requiredFeature,
      inputSchema: z.toJSONSchema(t.inputSchema, { io: 'input', unrepresentable: 'any' }),
    }));
    return Response.json({
      instructions: access.instructions,
      tools,
      usage:
        'GET sends arguments as query parameters (repeat a key for arrays); other methods send a JSON body. Path parameters (:pageId) fill the matching argument.',
    });
  }) as Promise<Response>;
