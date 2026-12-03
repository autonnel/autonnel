import { describe, it, expect, vi, beforeEach } from 'vitest';

const h = vi.hoisted(() => ({ repo: null as any }));
vi.mock('@/lib/agent/memory/repository', async (orig) => ({
  ...(await orig<typeof import('@/lib/agent/memory/repository')>()),
  makeMemoryRepository: () => h.repo,
}));

vi.mock('@/lib/agent/memory/authors', () => ({ withAuthorNames: async (r: unknown) => r }));

import { MemoryRepository, STORE_CORE_MAX } from '@/lib/agent/memory/repository';
import { runWithContext } from '@/modules/identity/infra/als-tenant-context';
import { PermissionSet } from '@/modules/identity/domain/permission-set';
import { toFeatureKey } from '@/modules/identity/domain/feature-key';
import { GET, PUT } from './core';
import { GET as REVISIONS } from './revisions';
import { POST as RESTORE } from './revisions/[id]/restore';
import { GET as MY_GET, PUT as MY_PUT } from '../../account/memory';

function fakeDb() {
  const memory: any[] = [];
  const revisions: any[] = [];
  let n = 0;
  const hit = (r: any, where: any = {}) => Object.entries(where).every(([k, v]) => r[k] === v);
  const db: any = {
    agentMemory: {
      findFirst: async ({ where }: any) => {
        const row = memory.find((r) => hit(r, where));
        return row ? { ...row } : null;
      },
      create: async ({ data }: any) => memory.push({ id: `m${++n}`, updatedAt: new Date(), ...data }),
      update: async ({ where, data }: any) => Object.assign(memory.find((r) => r.id === where.id), data),
      updateMany: async ({ where, data }: any) => {
        const hits = memory.filter((r) => Object.entries(where).every(([k, v]) => r[k] === v));
        hits.forEach((r) => Object.assign(r, data));
        return { count: hits.length };
      },
      createMany: async ({ data }: any) => {
        const fresh = data.filter((d: any) => !memory.some((r) => r.ownerKey === d.ownerKey));
        fresh.forEach((d: any) => memory.push({ id: `m${memory.length + 100}`, updatedAt: new Date(), ...d }));
        return { count: fresh.length };
      },
    },
    agentMemoryRevision: {
      create: async ({ data }: any) => revisions.push({ id: `r${++n}`, createdAt: new Date(Date.now() + n), ...data }),
      findFirst: async ({ where }: any) => revisions.find((r) => hit(r, where)) ?? null,
      findMany: async ({ where }: any) => revisions.filter((r) => hit(r, where)).sort((a, b) => b.createdAt - a.createdAt),
    },
  };
  db.$transaction = (fn: any) => fn(db);
  return { db, revisions };
}

const ctx = (method: string, url: string, body?: unknown, headers: Record<string, string> = {}, params: Record<string, string> = {}) =>
  ({
    request: new Request(`http://test${url}`, {
      method,
      headers: { 'content-type': 'application/json', ...headers },
      body: body === undefined ? undefined : JSON.stringify(body),
    }),
    params,
    locals: {},
  }) as never;

const as = (features: string[], fn: () => Response | Promise<Response>, userId = "u1") =>
  runWithContext(
    {
      tenantId: 'default',
      principal: { kind: 'user', userId, tenantId: 'default', permissions: PermissionSet.of(features.map(toFeatureKey)) } as never,
    },
    async () => fn(),
  ) as Promise<Response>;

let revisions: any[];
beforeEach(() => {
  const made = fakeDb();
  h.repo = new MemoryRepository(made.db);
  revisions = made.revisions;
});

describe('store memory routes', () => {
  it('needs Settings: Agent', async () => {
    expect((await as(['AGENT'], () => PUT(ctx('PUT', '/api/settings/agent-memory/core', { text: 'x' }))))).toHaveProperty('status', 403);
    expect((await as(['AGENT'], () => GET(ctx('GET', '/api/settings/agent-memory/core'))))).toHaveProperty('status', 403);
  });

  it('saves as a person and reads it back', async () => {
    const res = await as(['SETTINGS_AGENT'], () => PUT(ctx('PUT', '/api/settings/agent-memory/core', { text: 'Reports in USD.' })));
    expect(res.status).toBe(200);
    const body = (await (await as(['SETTINGS_AGENT'], () => GET(ctx('GET', '/api/settings/agent-memory/core')))).json()) as any;
    expect(body).toMatchObject({ memory: { text: 'Reports in USD.', updatedBy: 'u1' }, limit: STORE_CORE_MAX });
    expect(revisions[0]).toMatchObject({ target: 'core:store', authorKind: 'person', authorId: 'u1' });
  });

  it('rejects text over the limit with 400', async () => {
    const res = await as(['SETTINGS_AGENT'], () => PUT(ctx('PUT', '/api/settings/agent-memory/core', { text: 'x'.repeat(STORE_CORE_MAX + 1) })));
    expect(res.status).toBe(400);
  });

  it('lists store revisions and restores one as a new revision', async () => {
    await as(['SETTINGS_AGENT'], () => PUT(ctx('PUT', '/api/settings/agent-memory/core', { text: 'A' })));
    await as(['SETTINGS_AGENT'], () => PUT(ctx('PUT', '/api/settings/agent-memory/core', { text: 'B' })));
    const list = (await (await as(['SETTINGS_AGENT'], () => REVISIONS(ctx('GET', '/api/settings/agent-memory/revisions?target=core:store')))).json()) as any;
    expect(list.revisions.map((r: any) => r.after)).toEqual(['B', 'A']);
    const res = await as(['SETTINGS_AGENT'], () => RESTORE(ctx('POST', '/x', null, {}, { id: list.revisions[0].id })));
    expect(res.status).toBe(200);
    expect(revisions).toHaveLength(3);
    expect((await h.repo.readCore('store')).text).toBe('A');
  });

  it("never lists or restores someone's personal memory", async () => {
    await as(['AGENT'], () => MY_PUT(ctx('PUT', '/api/account/memory', { text: 'private' })), 'u2');
    const listed = await as(['SETTINGS_AGENT'], () => REVISIONS(ctx('GET', '/api/settings/agent-memory/revisions?target=core:u2')));
    expect(listed.status).toBe(404);
    const restored = await as(['SETTINGS_AGENT'], () => RESTORE(ctx('POST', '/x', null, {}, { id: revisions[0].id })));
    expect(restored.status).toBe(404);
  });
});

describe('personal memory routes', () => {
  it('refuses an Authorization header', async () => {
    const res = await as(['AGENT'], () => MY_GET(ctx('GET', '/api/account/memory', undefined, { authorization: 'Bearer ak_x' })));
    expect(res.status).toBe(403);
  });

  it('needs the Agent permission, like the page', async () => {
    expect((await as([], () => MY_GET(ctx('GET', '/api/account/memory')))).status).toBe(403);
    expect((await as([], () => MY_PUT(ctx('PUT', '/api/account/memory', { text: 'x' })))).status).toBe(403);
  });

  it('each person sees only their own text and history', async () => {
    await as(['AGENT'], () => MY_PUT(ctx('PUT', '/api/account/memory', { text: 'Mine.' })), 'u1');
    const mine = (await (await as(['AGENT'], () => MY_GET(ctx('GET', '/api/account/memory')), 'u1')).json()) as any;
    const theirs = (await (await as(['AGENT'], () => MY_GET(ctx('GET', '/api/account/memory')), 'u2')).json()) as any;
    expect(mine.memory.text).toBe('Mine.');
    expect(mine.revisions).toHaveLength(1);
    expect(theirs.memory.text).toBe('');
    expect(theirs.revisions).toEqual([]);
  });

  it('restores only its own revisions', async () => {
    await as(['AGENT'], () => MY_PUT(ctx('PUT', '/api/account/memory', { text: 'A' })), 'u1');
    await as(['AGENT'], () => MY_PUT(ctx('PUT', '/api/account/memory', { text: 'B' })), 'u1');
    const latest = revisions[1].id;
    const foreign = await as(['AGENT'], () => MY_PUT(ctx('PUT', '/api/account/memory', { restore: latest })), 'u2');
    expect(foreign.status).toBe(404);
    const own = await as(['AGENT'], () => MY_PUT(ctx('PUT', '/api/account/memory', { restore: latest })), 'u1');
    expect(own.status).toBe(200);
    expect((await h.repo.readCore('u1')).text).toBe('A');
  });
});
