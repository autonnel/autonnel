import { describe, it, expect, vi, beforeEach } from 'vitest';
import { runWithContext } from '@/modules/identity/infra/als-tenant-context';
import { PermissionSet } from '@/modules/identity/domain/permission-set';
import { toFeatureKey } from '@/modules/identity/domain/feature-key';
import { toTenantId } from '@/modules/shared-kernel/tenant-id';
import { DomainFileError } from '@/modules/site-config/domain/domain-file';



const h = vi.hoisted(() => ({
  rows: [] as Array<Record<string, any>>,
  domains: [{ id: 'd1', host: 'shop.com' }, { id: 'd2', host: 'other.com' }],
  fail: null as null | { status: 400 | 404 | 409 | 413; message: string },
}));

vi.mock('@/composition/make-site-config', () => {
  const meta = ({ content: _c, ...m }: Record<string, any>) => m;
  const find = (domainId: string, id: string) => {
    const r = h.rows.find((x) => x.id === id && x.domainId === domainId);
    if (!r) throw new (DomainFileErrorRef())(404, 'File not found');
    return r;
  };
  return {
    makeSiteConfig: () => ({
      domains: { list: async () => h.domains.map((d) => ({ ...d, isPrimary: false })) },
      files: {
        list: async (domainId: string) => h.rows.filter((r) => r.domainId === domainId).map(meta),
        usage: async (domainId: string) => {
          const own = h.rows.filter((r) => r.domainId === domainId);
          return { count: own.length, bytes: own.reduce((n, r) => n + r.size, 0) };
        },
        get: async (domainId: string, id: string) => meta(find(domainId, id)),
        read: async (domainId: string, path: string) => {
          const r = h.rows.find((x) => x.domainId === domainId && x.path === path)!;
          return { meta: meta(r), content: r.content };
        },
        create: async (domainId: string, input: { path: string; contentType?: string; content: Uint8Array }) => {
          if (h.fail) throw new (DomainFileErrorRef())(h.fail.status, h.fail.message);
          const r = { id: `f${h.rows.length + 1}`, domainId, path: input.path, contentType: input.contentType ?? 'text/plain', content: input.content, size: input.content.byteLength, sha256: 'sha', createdAt: new Date(), updatedAt: new Date(0) };
          h.rows.push(r);
          return meta(r);
        },
        update: async (domainId: string, id: string, patch: Record<string, any>) => {
          const r = find(domainId, id);
          if (patch.content) Object.assign(r, { content: patch.content, size: patch.content.byteLength });
          if (patch.path) r.path = patch.path;
          return meta(r);
        },
        remove: async (domainId: string, id: string) => {
          const r = find(domainId, id);
          h.rows.splice(h.rows.indexOf(r), 1);
        },
      },
    }),
  };
});

let DomainFileErrorClass: typeof DomainFileError;
function DomainFileErrorRef() {
  return DomainFileErrorClass;
}
DomainFileErrorClass = DomainFileError;

import { GET as LIST, POST } from '../files/index';
import { PUT, DELETE } from '../files/[fileId]';
import { GET as CONTENT } from '../files/[fileId]/content';

const TENANT = toTenantId('default');
const admin = { kind: 'user' as const, userId: 'u1', tenantId: TENANT, permissions: PermissionSet.of([toFeatureKey('SETTINGS_DOMAINS')]) };
const viewer = { ...admin, permissions: PermissionSet.of([]) };

function call(route: any, params: Record<string, string>, init: RequestInit = {}, principal: any = admin): Promise<Response> {
  const request = new Request('https://admin.test/x', init);
  return runWithContext({ tenantId: TENANT, principal }, () => route({ request, params, locals: {} } as never)) as Promise<Response>;
}

const json = (body: unknown, method = 'POST'): RequestInit => ({ method, headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
const all = Uint8Array.from({ length: 256 }, (_, i) => i);

beforeEach(() => {
  h.rows = [];
  h.fail = null;
});

describe('domain files admin API', () => {
  it('lists files, usage and limits', async () => {
    await call(POST, { id: 'd1' }, json({ path: '/a.txt', content: 'hello' }));
    const res = await call(LIST, { id: 'd1' });
    expect(res.status).toBe(200);
    const body = (await res.json()) as any;
    expect(body.files).toHaveLength(1);
    expect(body.files[0]).toMatchObject({ path: '/a.txt', size: 5, isText: true });
    expect(body.usage).toEqual({ count: 1, bytes: 5 });
    expect(body.limits).toEqual({ maxFileBytes: 10485760, maxFiles: 200, maxBytes: 52428800 });
    expect(body.host).toBe('shop.com');
  });

  it('forbids a principal without SETTINGS_DOMAINS and 404s an unknown domain', async () => {
    expect((await call(LIST, { id: 'd1' }, {}, viewer)).status).toBe(403);
    expect((await call(LIST, { id: 'nope' })).status).toBe(404);
  });

  it('stores multipart bytes exactly', async () => {
    const form = new FormData();
    form.set('path', '/x.png');
    form.set('file', new File([all], 'x.png', { type: 'image/png' }));
    const res = await call(POST, { id: 'd1' }, { method: 'POST', body: form });
    expect(res.status).toBe(201);
    expect(Array.from(h.rows[0]!.content as Uint8Array)).toEqual(Array.from(all));
  });

  it('decodes JSON utf8 and base64', async () => {
    await call(POST, { id: 'd1' }, json({ path: '/a.txt', content: 'hello', encoding: 'utf8' }));
    await call(POST, { id: 'd1' }, json({ path: '/b.bin', content: 'AAEC', encoding: 'base64' }));
    expect(new TextDecoder().decode(h.rows[0]!.content)).toBe('hello');
    expect(Array.from(h.rows[1]!.content as Uint8Array)).toEqual([0, 1, 2]);
    expect((await call(POST, { id: 'd1' }, json({ path: '/c.bin', content: '!!', encoding: 'base64' }))).status).toBe(400);
  });

  it('maps service errors to their status', async () => {
    for (const status of [400, 409, 413] as const) {
      h.fail = { status, message: `boom ${status}` };
      const res = await call(POST, { id: 'd1' }, json({ path: '/a.txt', content: 'x' }));
      expect(res.status).toBe(status);
      expect(((await res.json()) as any).error).toBe(`boom ${status}`);
    }
  });

  it('updates, deletes, and 404s a file of another domain', async () => {
    await call(POST, { id: 'd1' }, json({ path: '/a.txt', content: 'x' }));
    const updated = await call(PUT, { id: 'd1', fileId: 'f1' }, json({ path: '/b.txt', content: 'yy' }, 'PUT'));
    expect(await updated.json()).toMatchObject({ path: '/b.txt', size: 2 });
    expect((await call(PUT, { id: 'd2', fileId: 'f1' }, json({ content: 'z' }, 'PUT'))).status).toBe(404);
    expect((await call(DELETE, { id: 'd2', fileId: 'f1' }, { method: 'DELETE' })).status).toBe(404);
    expect((await call(DELETE, { id: 'd1', fileId: 'f1' }, { method: 'DELETE' })).status).toBe(200);
    expect(h.rows).toHaveLength(0);
  });

  it('downloads raw bytes as an attachment', async () => {
    const form = new FormData();
    form.set('path', '/.well-known/x.png');
    form.set('contentType', 'image/png');
    form.set('file', new File([all], 'x.png'));
    await call(POST, { id: 'd1' }, { method: 'POST', body: form });
    const res = await call(CONTENT, { id: 'd1', fileId: 'f1' });
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toBe('image/png');
    expect(res.headers.get('content-disposition')).toBe('attachment; filename="x.png"');
    expect(Array.from(new Uint8Array(await res.arrayBuffer()))).toEqual(Array.from(all));
    expect((await call(CONTENT, { id: 'd2', fileId: 'f1' })).status).toBe(404);
  });
});
