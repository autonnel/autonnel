import { describe, it, expect, vi, beforeEach } from 'vitest';

vi.mock('@/lib/audit/snapshot', () => ({ recordDomainAudit: async () => {} }));
import { ManageDomainFilesService } from './manage-domain-files.service';
import type { DomainFileRepository, DomainFileWrite } from './ports';
import { DomainFileError, MAX_FILE_BYTES, type DomainFileMeta, type ReservedPaths } from '../domain/domain-file';

type Row = DomainFileMeta & { content: Uint8Array };

function fakeRepo(): DomainFileRepository & { rows: Row[] } {
  const rows: Row[] = [];
  let seq = 0;
  const meta = ({ content: _c, ...m }: Row): DomainFileMeta => m;
  return {
    rows,
    async list(domainId) { return rows.filter((r) => r.domainId === domainId).map(meta); },
    async findById(id) { const r = rows.find((x) => x.id === id); return r ? meta(r) : null; },
    async findByPath(domainId, path) { const r = rows.find((x) => x.domainId === domainId && x.path === path); return r ? meta(r) : null; },
    async readContent(domainId, path) { const r = rows.find((x) => x.domainId === domainId && x.path === path); return r ? { meta: meta(r), content: r.content } : null; },
    async create(domainId, input: DomainFileWrite) {
      const row: Row = { id: `f${++seq}`, domainId, createdAt: new Date(), updatedAt: new Date(), ...input };
      rows.push(row);
      return meta(row);
    },
    async update(id, patch) { const r = rows.find((x) => x.id === id)!; Object.assign(r, patch, { updatedAt: new Date() }); return meta(r); },
    async delete(id) { rows.splice(rows.findIndex((x) => x.id === id), 1); },
    async usage(domainId) {
      const own = rows.filter((r) => r.domainId === domainId);
      return { count: own.length, bytes: own.reduce((n, r) => n + r.size, 0) };
    },
  };
}

const reserved: ReservedPaths = { prefixes: ['/api/'], paths: [], builtin: new Set() };
const bytes = (...b: number[]) => new Uint8Array(b);

async function expectStatus(promise: Promise<unknown>, status: number) {
  await expect(promise).rejects.toBeInstanceOf(DomainFileError);
  await expect(promise).rejects.toMatchObject({ status });
}

let repo: ReturnType<typeof fakeRepo>;
let onChange: ReturnType<typeof vi.fn>;
let service: ManageDomainFilesService;

beforeEach(() => {
  repo = fakeRepo();
  onChange = vi.fn(async () => {});
  service = new ManageDomainFilesService(repo, () => reserved, onChange);
});

describe('ManageDomainFilesService', () => {
  it('creates with size, sha256 and inferred type, and notifies once', async () => {
    const file = await service.create('d1', { path: '/a.bin', content: bytes(1, 2, 3) });
    expect(file.size).toBe(3);
    expect(file.sha256).toBe('039058c6f2c0cb492c533b0a4d14ef77cc0f78abccced5287d84a1a2011cfb81');
    expect(file.contentType).toBe('application/octet-stream');
    expect(onChange).toHaveBeenCalledTimes(1);
    expect(onChange).toHaveBeenCalledWith('d1');
  });

  it('keeps an explicit content type', async () => {
    const file = await service.create('d1', { path: '/a.txt', contentType: 'text/x-custom', content: bytes(65) });
    expect(file.contentType).toBe('text/x-custom');
  });

  it('rejects a duplicate path with 409', async () => {
    await service.create('d1', { path: '/a.txt', content: bytes(1) });
    await expectStatus(service.create('d1', { path: '/a.txt', content: bytes(2) }), 409);
  });

  it('rejects an invalid path with 400', async () => {
    await expectStatus(service.create('d1', { path: '/api/x.json', content: bytes(1) }), 400);
  });

  it('rejects a file over 10 MB with 413', async () => {
    await expectStatus(service.create('d1', { path: '/big.bin', content: new Uint8Array(MAX_FILE_BYTES + 1) }), 413);
  });

  it('rejects the 201st file with 413', async () => {
    for (let i = 0; i < 200; i++) await service.create('d1', { path: `/f${i}.txt`, content: bytes(1) });
    await expectStatus(service.create('d1', { path: '/one-more.txt', content: bytes(1) }), 413);
  });

  it('rejects going over 50 MB total and reports usage', async () => {
    for (let i = 0; i < 5; i++) await service.create('d1', { path: `/f${i}.bin`, content: new Uint8Array(MAX_FILE_BYTES) });
    const attempt = service.create('d1', { path: '/x.bin', content: bytes(1) });
    await expectStatus(attempt, 413);
    await expect(attempt).rejects.toThrow(/5 files, 50\.0 MB/);
  });

  it('counts a replacement net of the old size', async () => {
    for (let i = 0; i < 5; i++) await service.create('d1', { path: `/f${i}.bin`, content: new Uint8Array(MAX_FILE_BYTES) });
    const first = (await service.list('d1'))[0]!;
    const updated = await service.update('d1', first.id, { content: new Uint8Array(MAX_FILE_BYTES) });
    expect(updated.size).toBe(MAX_FILE_BYTES);
  });

  it('treats an id from another domain as not found', async () => {
    const file = await service.create('d1', { path: '/a.txt', content: bytes(1) });
    await expectStatus(service.get('d2', file.id), 404);
    await expectStatus(service.update('d2', file.id, { content: bytes(2) }), 404);
    await expectStatus(service.remove('d2', file.id), 404);
  });

  it('upserts by path', async () => {
    await service.upsertByPath('d1', '/a.txt', { content: bytes(1) });
    await service.upsertByPath('d1', '/a.txt', { content: bytes(2, 3) });
    expect(repo.rows).toHaveLength(1);
    expect(Array.from(repo.rows[0]!.content)).toEqual([2, 3]);
  });

  it('re-validates a renamed path and rejects collisions', async () => {
    const a = await service.create('d1', { path: '/a.txt', content: bytes(1) });
    await service.create('d1', { path: '/b.txt', content: bytes(1) });
    await expectStatus(service.update('d1', a.id, { path: '/b.txt' }), 409);
    await expectStatus(service.update('d1', a.id, { path: '/nope' }), 400);
    expect((await service.update('d1', a.id, { path: '/c.txt' })).path).toBe('/c.txt');
  });

  it('removes by path and 404s on a missing path', async () => {
    await service.create('d1', { path: '/a.txt', content: bytes(1) });
    await service.removeByPath('d1', '/a.txt');
    expect(repo.rows).toHaveLength(0);
    await expectStatus(service.removeByPath('d1', '/a.txt'), 404);
  });

  it('rejects content types the Headers API would refuse at serve time', async () => {
    for (const contentType of ['text/plain; charset=\u00fc', 'text/pl\u0000ain', 'notatype', 'text/plain; charset']) {
      await expectStatus(service.create('d1', { path: `/x${contentType.length}.txt`, contentType, content: bytes(1) }), 400);
    }
    const ok = await service.create('d1', { path: '/a.xml', contentType: 'application/xml; charset="utf-8"', content: bytes(1) });
    expect(ok.contentType).toBe('application/xml; charset="utf-8"');
  });
});
