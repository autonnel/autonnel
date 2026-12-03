import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import type { AuditEntryInput } from './types';

const h = vi.hoisted(() => ({ entries: [] as Array<AuditEntryInput & { tenantId: string; actor: unknown }> }));
vi.mock('./record', async (importOriginal) => {
  const ctx = await import('@/lib/tenant/context');
  return {
    ...(await importOriginal<typeof import('./record')>()),
    recordAudit: (entry: AuditEntryInput) => {
      ctx.markSemanticAudit();
      h.entries.push({ ...entry, tenantId: ctx.getCurrentTenantId(), actor: ctx.getAuditActor() });
    },
  };
});

import { onRequest } from '@/middleware';
import { recordRequestFallback } from './request-fallback';
import { recordAudit } from './record';
import { beginRequestAudit, runWithContext } from '@/lib/tenant/context';
import type { AuditActor } from './types';

const session: AuditActor = { kind: 'session', userId: 'u1', requestPath: '/api/x' };

function inRequest(actor: AuditActor, fn: () => void) {
  runWithContext({ tenantId: 't1', principal: null }, () => {
    beginRequestAudit({ actor });
    fn();
  });
}

beforeEach(() => {
  h.entries.length = 0;
});

describe('request fallback', () => {
  it('writes one request entry for an uninstrumented mutating route', () => {
    inRequest(session, () => recordRequestFallback('POST', '/api/order/o1/note', 200));
    expect(h.entries).toEqual([
      expect.objectContaining({
        action: 'request',
        entityType: 'request',
        summary: 'POST /api/order/o1/note -> 200',
        tenantId: 't1',
        actor: expect.objectContaining({ kind: 'session', userId: 'u1' }),
      }),
    ]);
  });

  it('records 4xx answers but not 5xx, reads or anonymous requests', () => {
    inRequest(session, () => recordRequestFallback('DELETE', '/api/funnel/f1', 404));
    inRequest(session, () => recordRequestFallback('PUT', '/api/funnel/f1', 500));
    inRequest(session, () => recordRequestFallback('GET', '/api/funnel/f1', 200));
    inRequest({ kind: 'system', requestPath: '/api/funnel' }, () => recordRequestFallback('POST', '/api/funnel', 401));
    expect(h.entries.map((e) => e.summary)).toEqual(['DELETE /api/funnel/f1 -> 404']);
  });

  it('nothing when a semantic entry was written in the request', () => {
    inRequest(session, () => {
      recordAudit({ action: 'funnel.updated', entityType: 'funnel', entityId: 'f1', summary: 'Changed funnel' });
      recordRequestFallback('PUT', '/api/funnel/f1', 200);
    });
    expect(h.entries.map((e) => e.action)).toEqual(['funnel.updated']);
  });

  it('admin recall dashboard writes and agent paths next to the chat are recorded', () => {
    inRequest(session, () => recordRequestFallback('PUT', '/api/recall/campaigns/c1', 200));
    inRequest(session, () => recordRequestFallback('DELETE', '/api/recall/suppressions/s1', 200));
    inRequest(session, () => recordRequestFallback('DELETE', '/api/agent/chats/1', 200));
    expect(h.entries.map((e) => e.summary)).toEqual([
      'PUT /api/recall/campaigns/c1 -> 200',
      'DELETE /api/recall/suppressions/s1 -> 200',
      'DELETE /api/agent/chats/1 -> 200',
    ]);
  });

  it('nothing for excluded paths', () => {
    for (const path of [
      '/api/shop/payment/webhook/stripe',
      '/api/auth/invite',
      '/api/cron/drain',
      '/api/checkout/session',
      '/api/payment/intent',
      '/api/agent/chat',
      '/api/agent/chat/stream',
      '/api/page/p1/chat',
      '/api/marketing/beacon',
      '/api/v1.1/probes/url',
      '/settings/users',
    ]) {
      inRequest(session, () => recordRequestFallback('POST', path, 200));
    }
    expect(h.entries).toEqual([]);
  });

  it('MCP posts are left to the tool call layer', () => {
    const mcp: AuditActor = { kind: 'mcp', userId: 'u1', apiKeyId: 'k1', requestPath: '/api/mcp' };
    inRequest(mcp, () => recordRequestFallback('POST', '/api/mcp', 200));
    expect(h.entries).toEqual([]);
  });
});

describe('request fallback in the middleware', () => {
  const prevAdminDomain = process.env.ADMIN_DOMAIN;
  beforeEach(() => {
    process.env.ADMIN_DOMAIN = 'admin.test';
  });
  afterEach(() => {
    if (prevAdminDomain === undefined) delete process.env.ADMIN_DOMAIN;
    else process.env.ADMIN_DOMAIN = prevAdminDomain;
  });
  const apiKeyActor: AuditActor = { kind: 'rest', userId: 'u7', apiKeyId: 'k7', requestPath: '/api/v1.1/orders/o1/deliver' };
  // What withApiPrincipal does: the route runs as the key's owner in the key's tenant.
  const adminRequest = (url: string, method: string) => {
    const request = new Request(url, { method });
    Object.defineProperty(request, 'headers', { value: new Headers({ host: 'admin.test' }) });
    return request;
  };
  const asApiKey = (fn: () => void) => async () => {
    runWithContext({ tenantId: 't9', principal: null, actor: apiKeyActor }, fn);
    return new Response('{}', { status: 200 });
  };

  it('after next(): the entry names the API key actor and tenant', async () => {
    const request = adminRequest('https://admin.test/api/v1.1/orders/o1/deliver', 'POST');
    await onRequest({ request, locals: {}, cookies: { has: () => false, get: () => undefined } } as any, vi.fn(asApiKey(() => {})));
    expect(h.entries).toEqual([
      expect.objectContaining({
        summary: 'POST /api/v1.1/orders/o1/deliver -> 200',
        tenantId: 't9',
        actor: expect.objectContaining({ kind: 'rest', apiKeyId: 'k7' }),
      }),
    ]);
  });

  it('no extra entry when the route wrote a semantic one', async () => {
    const request = adminRequest('https://admin.test/api/v1.1/funnels/f1', 'PUT');
    await onRequest({ request, locals: {}, cookies: { has: () => false, get: () => undefined } } as any, vi.fn(asApiKey(() =>
      recordAudit({ action: 'funnel.updated', entityType: 'funnel', entityId: 'f1', summary: 'Changed funnel' }),
    )));
    expect(h.entries.map((e) => e.action)).toEqual(['funnel.updated']);
  });
});
