import { apiChannelOf, type ApiChannel } from '@/lib/api/api-channel';
import { getAgentAccess } from './config';

function channelDisabledResponse(channel: ApiChannel, origin: string): Response {
  const body =
    channel === 'rest'
      ? {
          error: {
            code: 'rest_disabled',
            type: 'permission_error',
            message: `The REST API is disabled on this instance. Use the MCP server at ${origin}/api/mcp with the same Bearer key.`,
          },
        }
      : {
          jsonrpc: '2.0',
          error: {
            code: -32000,
            message: `MCP is disabled on this instance. Use the REST API; GET ${origin}/api/v1.1/tools lists every operation.`,
          },
          id: null,
        };
  return new Response(JSON.stringify(body), { status: 403, headers: { 'Content-Type': 'application/json' } });
}

// The answer for an API key request over a channel the operator switched off, or null when it may go on.
export async function closedChannelResponse(request: Request): Promise<Response | null> {
  const url = new URL(request.url);
  const channel = apiChannelOf(url.pathname);
  if (!channel) return null;
  const access = await getAgentAccess([]);
  const open = channel === 'mcp' ? access.mcpEnabled : access.restEnabled;
  return open ? null : channelDisabledResponse(channel, url.origin);
}
