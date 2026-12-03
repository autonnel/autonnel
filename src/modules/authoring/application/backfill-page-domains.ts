export interface BackfillPageDomainsDeps {
  listPageIdsAndSlugs(): Promise<Array<{ id: string; slug: string }>>;
  listDomainIds(): Promise<string[]>;
  insertMissing(rows: Array<{ pageId: string; domainId: string; slug: string }>): Promise<number>;
  readMarker(): Promise<boolean>;
  writeMarker(): Promise<void>;
}

export interface BackfillPageDomainsResult {
  inserted: number;
  skipped: 'marker' | 'no-domains' | null;
}

export const PAGE_DOMAIN_BACKFILL_MARKER_KEY = 'pages.domain_backfill_done';

// Attaches every existing page to every existing domain once. With zero domains the marker stays
// unset so the first domain added later triggers the backfill.
export async function backfillPageDomains(deps: BackfillPageDomainsDeps): Promise<BackfillPageDomainsResult> {
  if (await deps.readMarker()) return { inserted: 0, skipped: 'marker' };
  const domainIds = await deps.listDomainIds();
  if (domainIds.length === 0) return { inserted: 0, skipped: 'no-domains' };
  const pages = await deps.listPageIdsAndSlugs();
  const rows = pages.flatMap((page) =>
    domainIds.map((domainId) => ({ pageId: page.id, domainId, slug: page.slug })),
  );
  const inserted = rows.length > 0 ? await deps.insertMissing(rows) : 0;
  await deps.writeMarker();
  return { inserted, skipped: null };
}

export interface BackfillPageDefaultsDeps {
  hasDomains(): Promise<boolean>;
  /** Marks a default on every page that has domains but none marked; returns pages changed. */
  repairDefaults(): Promise<number>;
  readMarker(): Promise<boolean>;
  writeMarker(): Promise<void>;
}

export interface BackfillPageDefaultsResult {
  updated: number;
  skipped: 'marker' | 'no-domains' | null;
}

export const PAGE_DEFAULT_DOMAIN_BACKFILL_MARKER_KEY = 'pages.default_domain_backfill_done';

// Separate marker from the domain backfill so tenants backfilled before defaults existed still run
// it. With zero domains the marker stays unset so the first domain added later runs it.
export async function backfillPageDefaultDomains(deps: BackfillPageDefaultsDeps): Promise<BackfillPageDefaultsResult> {
  if (await deps.readMarker()) return { updated: 0, skipped: 'marker' };
  if (!(await deps.hasDomains())) return { updated: 0, skipped: 'no-domains' };
  const updated = await deps.repairDefaults();
  await deps.writeMarker();
  return { updated, skipped: null };
}
