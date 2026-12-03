import { apiChannelOf } from '@/lib/api/api-channel';
import { getClientIp } from '@/lib/api/client-ip';
import type { Principal } from '@/modules/shared-kernel/principal';
import type { AuditActor } from './types';

const IP_MAX = 64;
const USER_AGENT_MAX = 256;
const PATH_MAX = 512;

export function requestActorDetails(request: Request): Pick<AuditActor, 'ip' | 'userAgent' | 'requestPath'> {
  const details: Pick<AuditActor, 'ip' | 'userAgent' | 'requestPath'> = {};
  const ip = getClientIp(request);
  if (ip !== 'unknown') details.ip = ip.slice(0, IP_MAX);
  const userAgent = request.headers.get('user-agent');
  if (userAgent) details.userAgent = userAgent.slice(0, USER_AGENT_MAX);
  details.requestPath = new URL(request.url).pathname.slice(0, PATH_MAX);
  return details;
}

export function requestAuditActor(principal: Principal | null, request: Request): AuditActor {
  const details = requestActorDetails(request);
  if (principal?.kind === 'apiClient') {
    const kind = apiChannelOf(details.requestPath ?? '') ?? 'rest';
    return { kind, userId: principal.userId, apiKeyId: principal.apiKeyId, ...details };
  }
  if (principal) return { kind: 'session', userId: principal.userId, ...details };
  if (details.requestPath?.startsWith('/api/cron/')) return { kind: 'cron', ...details };
  return { kind: 'system', ...details };
}
