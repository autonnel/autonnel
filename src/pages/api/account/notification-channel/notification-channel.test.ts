import { describe, it, expect, vi, beforeEach } from 'vitest';

let principal: unknown = null;
const docs = vi.hoisted(() => new Map<string, unknown>());
const sent = vi.hoisted(() => [] as unknown[]);

vi.mock('@/modules/identity/application/principal-resolution', () => ({
  requireFeature: vi.fn(),
  getPrincipal: () => principal,
  ForbiddenError: class extends Error {},
}));
vi.mock('@/lib/config/get-config', () => ({
  getConfig: async (key: string) => structuredClone(docs.get(key)),
  setConfigPath: async (key: string, path: string[], value: unknown) => {
    const doc = (docs.get(key) as Record<string, unknown>) ?? {};
    doc[path[0]!] = value;
    docs.set(key, doc);
  },
  deleteConfigPath: async (key: string, path: string[]) => {
    const doc = docs.get(key) as Record<string, unknown> | undefined;
    if (doc) delete doc[path[0]!];
  },
}));
vi.mock('@/lib/services/notification-dispatcher', () => ({
  dispatchToChannel: async (channel: unknown) => {
    sent.push(channel);
    return { channel: 'feishu', status: 'sent' };
  },
}));
vi.mock('@/composition/make-messaging', () => ({ sendAdHocEmail: async () => undefined }));
vi.mock('@/lib/tenant/context', async (orig) => ({ ...(await orig<typeof import('@/lib/tenant/context')>()), getCurrentTenantId: () => 't' }));

import { MemoryCacheAdapter, setCache } from '@/lib/adapters/cache';
import { DELETE, GET, PUT } from './index';
import { POST as TEST } from './test';

const FEISHU = 'https://open.feishu.cn/open-apis/bot/v2/hook/abcd1234';

const ctx = (method: string, body?: unknown, headers: Record<string, string> = {}) =>
  ({
    request: new Request('https://shop.example/api/account/notification-channel', {
      method,
      headers: { 'content-type': 'application/json', ...headers },
      body: body === undefined ? undefined : JSON.stringify(body),
    }),
    url: new URL('https://shop.example/api/account/notification-channel'),
    params: {},
    locals: {},
  }) as never;

const json = async (res: unknown) => ({ status: (res as Response).status, body: await (res as Response).json() });

beforeEach(() => {
  docs.clear();
  sent.length = 0;
  setCache(new MemoryCacheAdapter());
  principal = { kind: 'user', userId: 'u1', tenantId: 't', permissions: new Set() };
});

describe('personal notification method routes', () => {
  it('refuse API keys', async () => {
    expect((await json(await GET(ctx('GET', undefined, { authorization: 'Bearer k' })))).status).toBe(403);
    expect((await json(await PUT(ctx('PUT', { channel: { type: 'email', address: 'a@b.co' } }, { authorization: 'Bearer k' })))).status).toBe(403);
  });

  it('save a Feishu bot, show it masked, and keep it to its owner', async () => {
    expect((await json(await GET(ctx('GET')))).body).toEqual({ channel: null });
    const put = await json(await PUT(ctx('PUT', { channel: { type: 'feishu', webhookUrl: FEISHU, secret: 'sig' } })));
    expect(put.body).toEqual({ channel: { type: 'feishu', webhookUrl: '••••1234', hasSecret: true } });
    expect(((await json(await GET(ctx('GET')))).body as any).channel.webhookUrl).toBe('••••1234');
    principal = { kind: 'user', userId: 'u2', tenantId: 't', permissions: new Set() };
    expect((await json(await GET(ctx('GET')))).body).toEqual({ channel: null });
  });

  it('reject an address that is not a Feishu bot', async () => {
    const res = await json(await PUT(ctx('PUT', { channel: { type: 'feishu', webhookUrl: 'https://evil.test/x' } })));
    expect(res.status).toBe(400);
  });

  it('test the form values before saving, then the saved method, at most once per 10 seconds', async () => {
    expect((await json(await TEST(ctx('POST', { channel: { type: 'slack', webhookUrl: 'https://hooks.slack.com/s/x' } })))).body).toEqual({ ok: true });
    expect(sent).toEqual([{ type: 'slack', webhookUrl: 'https://hooks.slack.com/s/x' }]);
    expect((await json(await TEST(ctx('POST', null)))).status).toBe(400);
    await json(await PUT(ctx('PUT', { channel: { type: 'email', address: 'me@b.co' } })));
    setCache(new MemoryCacheAdapter());
    expect((await json(await TEST(ctx('POST', null)))).body).toEqual({ ok: true });
    expect(sent.at(-1)).toEqual({ type: 'email', recipients: ['me@b.co'] });
    expect((await json(await TEST(ctx('POST', null)))).status).toBe(429);
  });

  it('remove the method', async () => {
    await json(await PUT(ctx('PUT', { channel: { type: 'email', address: 'me@b.co' } })));
    await json(await DELETE(ctx('DELETE')));
    expect((await json(await GET(ctx('GET')))).body).toEqual({ channel: null });
  });
});
