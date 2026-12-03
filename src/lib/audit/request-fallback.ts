import { getPublicPluginPaths, getPublicPluginPrefixes } from '@/lib/plugins/registry';
import { requestAuditState, runWithActor, runWithTenant } from '@/lib/tenant/context';
import { recordAudit } from './record';

const MUTATING = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);

// Shop, auth, cron, checkout, payment and other webhooks, public beacons, and conversation turns
// (chats and probes are not changes; a confirmed agent action is recorded by its tool).
const EXCLUDED_PREFIXES = [
  '/api/shop/',
  '/api/auth/',
  '/api/cron/',
  '/api/checkout/',
  '/api/payment/',
  '/api/marketing/beacon',
  '/api/health',
  '/api/page/ai-chat',
  '/api/page/grapes-ai-chat',
  '/api/v1.1/probes/',
  // Recorded per tool call (lib/audit/tool-call): over SSE the tools run after this response.
  '/api/mcp',
];
const EXCLUDED_PATTERNS = [/^\/api\/agent\/chat(\/|$)/, /\/webhooks?(\/|$)/, /^\/api\/page\/[^/]+\/chat(-sessions)?(\/|$)/];

export function isFallbackExcludedPath(pathname: string): boolean {
  if (!pathname.startsWith('/api/')) return true;
  if (EXCLUDED_PREFIXES.some((prefix) => pathname === prefix.replace(/\/$/, '') || pathname.startsWith(prefix))) return true;
  if (EXCLUDED_PATTERNS.some((re) => re.test(pathname))) return true;
  if (getPublicPluginPrefixes().some((prefix) => pathname.startsWith(prefix))) return true;
  return getPublicPluginPaths().some((path) => pathname === path || pathname.startsWith(`${path}/`));
}

// The request-level entry for a mutating admin request that wrote no semantic entry, so nothing
// done through the admin, REST or MCP is invisible. Anonymous requests are not admin changes.
export function recordRequestFallback(method: string, pathname: string, status: number): void {
  try {
    if (!MUTATING.has(method) || status >= 500 || isFallbackExcludedPath(pathname)) return;
    const state = requestAuditState();
    if (!state || state.semanticWritten) return;
    if (state.actor.kind === 'system' || (!state.actor.userId && !state.actor.apiKeyId)) return;
    runWithTenant(state.tenantId, () =>
      runWithActor(state.actor, () =>
        recordAudit({
          action: 'request',
          entityType: 'request',
          summary: `${method} ${pathname} -> ${status}`,
        }),
      ),
    );
  } catch {
    // The fallback never affects the response.
  }
}
