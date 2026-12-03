import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { AuditEntryInput } from '@/lib/audit/types';

const h = vi.hoisted(() => ({
  entries: [] as AuditEntryInput[],
  pagesOf: new Map<string, string[]>([['d1', ['p1', 'p2']]]),
  snapshots: [] as string[][],
  hosts: [] as Array<string | undefined>,
}));
vi.mock('@/lib/audit/record', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/audit/record')>()),
  recordAudit: (entry: AuditEntryInput) => h.entries.push(entry),
  snapshotAuditPages: async (ids: string[], host?: string) => {
    h.snapshots.push(ids);
    h.hosts.push(host);
    return ids.map((pageId) => ({ pageId, url: `https://shop.com/${pageId}`, funnelIds: ['f1'] }));
  },
}));
vi.mock('@/modules/platform/infra/prisma-tenant-extension', () => ({
  getTenantPrisma: () => ({
    domain: {
      findFirst: async ({ where }: { where: { id: string } }) =>
        h.pagesOf.has(where.id) ? { host: 'shop.com', pages: h.pagesOf.get(where.id)!.map((pageId) => ({ pageId })) } : null,
    },
  }),
}));

import { ManageDomainsService } from './manage-domains.service';
import { ManageScriptsService } from './manage-scripts.service';
import { ManageDomainFilesService } from './manage-domain-files.service';
import { Domain, EMPTY_DOMAIN_IDENTITY } from '../domain/domain';
import { GlobalScript } from '../domain/global-script';
import { REDACTED } from '@/lib/audit/record';

const domain = (over: Partial<{ id: string; host: string; isPrimary: boolean; identity: typeof EMPTY_DOMAIN_IDENTITY; storage: unknown; staticSubdomain: string | null }> = {}) =>
  Domain.rehydrate({ id: 'd1', tenantId: 't', host: 'shop.com', isPrimary: false, ...over });

function domainsRepo(existing: Domain[]) {
  const rows = new Map(existing.map((d) => [d.id, d]));
  const copy = (d: Domain | undefined) => (d ? Domain.rehydrate({ ...d, identity: { ...d.identity } }) : null);
  return {
    list: async () => [...rows.values()].map((d) => copy(d)!),
    findById: async (id: string) => copy(rows.get(id)),
    findByHost: async () => null,
    findByHostAcrossTenants: async () => null,
    create: async (d: Domain) => {
      const created = domain({ id: 'd9', host: d.host });
      rows.set(created.id, created);
      return created;
    },
    setPrimary: async (id: string) => {
      for (const d of rows.values()) d.isPrimary = d.id === id;
      return copy(rows.get(id))!;
    },
    updateIdentity: async (id: string, identity: typeof EMPTY_DOMAIN_IDENTITY) => {
      rows.get(id)!.identity = identity;
      return copy(rows.get(id))!;
    },
    updateStorage: async (id: string, input: { staticSubdomain: string | null; storage: unknown }) => {
      Object.assign(rows.get(id)!, input);
      return copy(rows.get(id))!;
    },
    delete: async (id: string) => {
      rows.delete(id);
    },
  };
}

beforeEach(() => {
  h.entries.length = 0;
  h.snapshots.length = 0;
  h.hosts.length = 0;
});

describe('ManageDomainsService audit entries', () => {
  it('domain.added', async () => {
    const svc = new ManageDomainsService(domainsRepo([domain({ isPrimary: true })]) as never, () => 't');
    await svc.add({ host: 'new.com' });
    expect(h.entries).toEqual([
      expect.objectContaining({ action: 'domain.added', entityType: 'domain', entityId: 'd9', entityLabel: 'new.com', context: { pageIds: [] } }),
    ]);
  });

  it('domain.primary_changed naming the previous primary, none when already primary', async () => {
    const svc = new ManageDomainsService(domainsRepo([domain({ id: 'd0', host: 'old.com', isPrimary: true }), domain()]) as never, () => 't');
    await svc.setPrimary('d1');
    await svc.setPrimary('d1');
    expect(h.entries).toEqual([
      expect.objectContaining({ action: 'domain.primary_changed', entityId: 'd1', changes: [{ field: 'primary', before: 'old.com', after: 'shop.com' }], context: { pageIds: ['p1', 'p2'] } }),
    ]);
  });

  it('domain.settings_changed with branding and email prefixes', async () => {
    const svc = new ManageDomainsService(domainsRepo([domain()]) as never, () => 't');
    await svc.updateIdentity('d1', { ...EMPTY_DOMAIN_IDENTITY, storeName: 'Shop', fromName: 'Team' });
    expect(h.entries).toHaveLength(1);
    expect(h.entries[0]).toMatchObject({
      action: 'domain.settings_changed',
      entityLabel: 'shop.com',
      changes: [{ field: 'branding.storeName', before: null, after: 'Shop' }, { field: 'email.fromName', before: null, after: 'Team' }],
    });
    await svc.updateIdentity('d1', { ...EMPTY_DOMAIN_IDENTITY, storeName: 'Shop', fromName: 'Team' });
    expect(h.entries).toHaveLength(1);
  });

  it('domain.settings_changed for storage with the secret redacted', async () => {
    const svc = new ManageDomainsService(domainsRepo([domain({ storage: { bucket: 'a', secretAccessKey: 'old-secret' } })]) as never, () => 't');
    await svc.updateStorage('d1', { staticSubdomain: 'static', storage: { bucket: 'b', secretAccessKey: 'new-secret' } });
    const [entry] = h.entries;
    expect(entry.changes).toEqual([
      { field: 'storage.staticSubdomain', before: null, after: 'static' },
      { field: 'storage.bucket', before: 'a', after: 'b' },
      { field: 'storage.secretAccessKey', before: REDACTED, after: REDACTED },
    ]);
    expect(JSON.stringify(entry)).not.toContain('secret"');
    expect(JSON.stringify(entry)).not.toMatch(/old-secret|new-secret/);
  });

  it('domain.removed with the attached pages captured before removal', async () => {
    const svc = new ManageDomainsService(domainsRepo([domain()]) as never, () => 't');
    await svc.remove('d1');
    expect(h.entries).toHaveLength(1);
    expect(h.entries[0]).toMatchObject({ action: 'domain.removed', entityId: 'd1', entityLabel: 'shop.com' });
    expect(h.entries[0].context?.pageRefs?.map((r) => r.url)).toEqual(['https://shop.com/p1', 'https://shop.com/p2']);
    expect(h.hosts).toEqual(['shop.com']);
  });

  it('nothing when removing the primary of several domains is refused', async () => {
    const svc = new ManageDomainsService(domainsRepo([domain({ isPrimary: true }), domain({ id: 'd2', host: 'b.com' })]) as never, () => 't');
    await expect(svc.remove('d1')).rejects.toThrow();
    expect(h.entries).toEqual([]);
  });
});

describe('ManageScriptsService audit entries', () => {
  function setup() {
    const rows = new Map<string, GlobalScript>();
    const repo = {
      list: async () => [...rows.values()],
      findById: async (id: string) => rows.get(id) ?? null,
      create: async (s: GlobalScript) => {
        s.id = 's1';
        rows.set(s.id, s);
        return s;
      },
      update: async (s: GlobalScript) => s,
      delete: async (id: string) => {
        rows.delete(id);
      },
    };
    return new ManageScriptsService(repo, () => 't');
  }

  it('records add, edit and removal as domain.settings_changed under customCode', async () => {
    const svc = setup();
    await svc.create('d1', { name: 'Pixel', content: '<script>1</script>', position: 'HEAD' });
    await svc.update('d1', 's1', { enabled: false });
    await svc.remove('d1', 's1');
    expect(h.entries.map((e) => e.action)).toEqual(['domain.settings_changed', 'domain.settings_changed', 'domain.settings_changed']);
    expect(h.entries[0].changes).toEqual(expect.arrayContaining([{ field: 'customCode.Pixel.position', before: null, after: 'HEAD' }]));
    expect(h.entries[1].changes).toEqual([{ field: 'customCode.Pixel.enabled', before: true, after: false }]);
    expect(h.entries[2].changes).toEqual(expect.arrayContaining([{ field: 'customCode.Pixel.position', before: 'HEAD', after: null }]));
    expect(h.entries[0]).toMatchObject({ entityId: 'd1', entityLabel: 'shop.com', context: { pageIds: ['p1', 'p2'] } });
    expect(JSON.stringify(h.entries)).not.toContain('<script>');
  });
});

describe('ManageDomainFilesService audit entries', () => {
  function setup() {
    const rows: Array<Record<string, any>> = [];
    const repo = {
      list: async () => rows,
      findById: async (id: string) => rows.find((r) => r.id === id) ?? null,
      findByPath: async (_d: string, path: string) => rows.find((r) => r.path === path) ?? null,
      readContent: async () => null,
      create: async (domainId: string, input: Record<string, unknown>) => {
        const row = { id: `f${rows.length + 1}`, domainId, createdAt: new Date(), updatedAt: new Date(), ...input };
        rows.push(row);
        return row;
      },
      update: async (id: string, patch: Record<string, unknown>) => Object.assign(rows.find((r) => r.id === id)!, patch),
      delete: async (id: string) => {
        rows.splice(rows.findIndex((r) => r.id === id), 1);
      },
      usage: async () => ({ count: rows.length, bytes: 0 }),
    };
    return new ManageDomainFilesService(repo as never, () => ({ prefixes: ['/api/'], paths: [], builtin: new Set() }), async () => {});
  }

  it('domain.file_put on create and replace, domain.file_deleted on delete', async () => {
    const svc = setup();
    await svc.upsertByPath('d1', '/ads.txt', { content: new Uint8Array([1]) });
    await svc.upsertByPath('d1', '/ads.txt', { content: new Uint8Array([2, 3]) });
    await svc.removeByPath('d1', '/ads.txt');
    expect(h.entries.map((e) => e.action)).toEqual(['domain.file_put', 'domain.file_put', 'domain.file_deleted']);
    expect(h.entries[0]).toMatchObject({ entityType: 'domain', entityId: 'd1', entityLabel: 'shop.com' });
    expect(h.entries[0].changes).toEqual(expect.arrayContaining([{ field: 'files./ads.txt.size', before: null, after: 1 }]));
    expect(h.entries[1].changes).toEqual(expect.arrayContaining([{ field: 'files./ads.txt.size', before: 1, after: 2 }]));
    expect(h.entries[2].changes).toEqual(expect.arrayContaining([{ field: 'files./ads.txt.size', before: 2, after: null }]));
  });

  it('nothing for a refused upload', async () => {
    const svc = setup();
    await expect(svc.create('d1', { path: '/api/x.txt', content: new Uint8Array([1]) })).rejects.toThrow();
    expect(h.entries).toEqual([]);
  });
});
