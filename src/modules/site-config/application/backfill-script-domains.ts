export interface LegacyScript {
  id: string;
  name: string;
  content: string;
  position: string;
  enabled: boolean;
  order: number;
}

export interface BackfillScriptDomainsDeps {
  listUnassigned(): Promise<LegacyScript[]>;
  listDomainIds(): Promise<string[]>;
  // Inserts the copies and deletes the originals atomically, so a rerun never duplicates.
  replaceWithCopies(originalIds: string[], copies: Array<Omit<LegacyScript, 'id'> & { domainId: string }>): Promise<number>;
}

// Scripts from before custom code moved onto domains ran on every page; each becomes one copy per
// domain. With no domain yet they stay unassigned, and the first domain added runs this again.
export async function backfillScriptDomains(deps: BackfillScriptDomainsDeps): Promise<{ copied: number }> {
  const legacy = await deps.listUnassigned();
  if (legacy.length === 0) return { copied: 0 };
  const domainIds = await deps.listDomainIds();
  if (domainIds.length === 0) return { copied: 0 };
  const copies = legacy.flatMap(({ id: _id, ...script }) => domainIds.map((domainId) => ({ ...script, domainId })));
  return { copied: await deps.replaceWithCopies(legacy.map((s) => s.id), copies) };
}
