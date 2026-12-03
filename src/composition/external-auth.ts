import type { APIContext } from 'astro';
import { makeIdentity } from './make-identity';
import { resolveIdentityDeps } from './identity-deps';
import { runWithContext } from '@/lib/tenant/context';
import { ForbiddenError } from '@/modules/identity/published/principal';
import type { ApiClientPrincipal } from '@/modules/shared-kernel/principal';
import { getAgentAccess } from '@/lib/agent-access/config';
import { allToolDefinitions } from '@/composition/mcp/tools';
import { apiChannelOf, type ApiChannel } from '@/lib/api/api-channel';
import { requestAuditActor } from '@/lib/audit/actor';

export class WriteAccessDeniedError extends Error {
  constructor() {
    super('Write access is not enabled for this API key');
    this.name = 'WriteAccessDeniedError';
  }
}

// Mutating external routes need BOTH the coarse writeAccess flag and the specific feature grant.
export function requireWriteAccess(principal: ApiClientPrincipal): void {
  if (!principal.writeAccess) throw new WriteAccessDeniedError();
}

const WRITE_DENIED = {
  error: {
    message: 'Write access is not enabled for this API key. Enable it in API Settings.',
    type: 'permission_error',
    code: 'write_access_denied',
  },
} as const;

export { apiChannelOf, type ApiChannel } from '@/lib/api/api-channel';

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

async function isChannelDisabled(channel: ApiChannel): Promise<boolean> {
  const access = await getAgentAccess(allToolDefinitions().map((t) => t.name));
  return channel === 'mcp' ? !access.mcpEnabled : !access.restEnabled;
}

export async function withApiPrincipal<T>(
  context: APIContext,
  fn: (principal: ApiClientPrincipal) => Promise<T>,
): Promise<T | Response> {
  const identity = makeIdentity(resolveIdentityDeps(context));
  const header = context.request.headers.get('authorization');
  const principal = await identity.apiAuth.authenticate(header);
  if (!principal) {
    return new Response(JSON.stringify({ error: 'Unauthorized' }), { status: 401 });
  }
  const url = new URL(context.request.url);
  const channel = apiChannelOf(url.pathname);
  const actor = requestAuditActor(principal, context.request);
  return runWithContext({ tenantId: principal.tenantId, principal, actor }, async () => {
    if (channel && (await isChannelDisabled(channel))) return channelDisabledResponse(channel, url.origin);
    try {
      return await fn(principal);
    } catch (err) {
      if (err instanceof WriteAccessDeniedError) {
        return new Response(JSON.stringify(WRITE_DENIED), {
          status: 403,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      if (err instanceof ForbiddenError) {
        return new Response(JSON.stringify({ error: 'Forbidden' }), { status: 403 });
      }
      throw err;
    }
  });
}
