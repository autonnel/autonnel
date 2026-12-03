import { describe, it, expect, vi } from 'vitest';
import {
  backfillPageDefaultDomains,
  backfillPageDomains,
  PAGE_DEFAULT_DOMAIN_BACKFILL_MARKER_KEY,
  PAGE_DOMAIN_BACKFILL_MARKER_KEY,
  type BackfillPageDefaultsDeps,
  type BackfillPageDomainsDeps,
} from './backfill-page-domains';

function makeDeps(over: Record<string, unknown> = {}): Record<string, ReturnType<typeof vi.fn>> & BackfillPageDomainsDeps {
  let marker = false;
  const deps = {
    listPageIdsAndSlugs: vi.fn(async () => [
      { id: 'p1', slug: 'home' },
      { id: 'p2', slug: 'about' },
    ]),
    listDomainIds: vi.fn(async () => ['d1', 'd2']),
    insertMissing: vi.fn(async (rows: unknown[]) => rows.length),
    readMarker: vi.fn(async () => marker),
    writeMarker: vi.fn(async () => {
      marker = true;
    }),
    ...over,
  };
  return deps as never;
}

describe('backfillPageDomains', () => {
  it('does nothing when the marker is set', async () => {
    const deps = makeDeps({ readMarker: vi.fn(async () => true) });
    expect(await backfillPageDomains(deps)).toEqual({ inserted: 0, skipped: 'marker' });
    expect(deps.insertMissing).not.toHaveBeenCalled();
  });

  it('skips without writing the marker when there are no domains', async () => {
    const deps = makeDeps({ listDomainIds: vi.fn(async () => []) });
    expect(await backfillPageDomains(deps)).toEqual({ inserted: 0, skipped: 'no-domains' });
    expect(deps.insertMissing).not.toHaveBeenCalled();
    expect(deps.writeMarker).not.toHaveBeenCalled();
  });

  it('inserts pages x domains rows and writes the marker; second run is a no-op', async () => {
    const deps = makeDeps();
    const first = await backfillPageDomains(deps);
    expect(first).toEqual({ inserted: 4, skipped: null });
    expect(deps.insertMissing).toHaveBeenCalledWith([
      { pageId: 'p1', domainId: 'd1', slug: 'home' },
      { pageId: 'p1', domainId: 'd2', slug: 'home' },
      { pageId: 'p2', domainId: 'd1', slug: 'about' },
      { pageId: 'p2', domainId: 'd2', slug: 'about' },
    ]);
    expect(deps.writeMarker).toHaveBeenCalledTimes(1);
    expect(await backfillPageDomains(deps)).toEqual({ inserted: 0, skipped: 'marker' });
    expect(deps.insertMissing).toHaveBeenCalledTimes(1);
  });
});

describe('backfillPageDefaultDomains', () => {
  function makeDefaultDeps(over: Partial<BackfillPageDefaultsDeps> = {}) {
    let marker = false;
    let missing = 3;
    return {
      hasDomains: vi.fn(async () => true),
      repairDefaults: vi.fn(async () => {
        const n = missing;
        missing = 0;
        return n;
      }),
      readMarker: vi.fn(async () => marker),
      writeMarker: vi.fn(async () => {
        marker = true;
      }),
      ...over,
    };
  }

  it('uses its own marker key, valid under the config key pattern', () => {
    expect(PAGE_DEFAULT_DOMAIN_BACKFILL_MARKER_KEY).toBe('pages.default_domain_backfill_done');
    expect(PAGE_DEFAULT_DOMAIN_BACKFILL_MARKER_KEY).not.toBe(PAGE_DOMAIN_BACKFILL_MARKER_KEY);
  });

  it('sets defaults once and is a no-op on rerun', async () => {
    const deps = makeDefaultDeps();
    expect(await backfillPageDefaultDomains(deps)).toEqual({ updated: 3, skipped: null });
    expect(deps.writeMarker).toHaveBeenCalledTimes(1);
    expect(await backfillPageDefaultDomains(deps)).toEqual({ updated: 0, skipped: 'marker' });
    expect(deps.repairDefaults).toHaveBeenCalledTimes(1);
  });

  it('leaves the marker unset while the tenant has no domains', async () => {
    const deps = makeDefaultDeps({ hasDomains: vi.fn(async () => false) });
    expect(await backfillPageDefaultDomains(deps)).toEqual({ updated: 0, skipped: 'no-domains' });
    expect(deps.repairDefaults).not.toHaveBeenCalled();
    expect(deps.writeMarker).not.toHaveBeenCalled();
  });
});
