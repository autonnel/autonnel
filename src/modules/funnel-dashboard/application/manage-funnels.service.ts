import { TagValidationError } from '@/lib/funnels/tags';
import type { Attributes } from '@/lib/tags/filter';
import { diffFields, recordAudit } from '@/lib/audit/record';
import { auditFunnelBefore, auditPagesBefore } from '@/lib/audit/snapshot';
import { funnelUrlHref, type FunnelUrl, type FunnelUrlInput, type FunnelUrlTarget } from '@/lib/funnels/funnel-url';
import type { FunnelPatch, FunnelRecord, FunnelRepository, FunnelSummary, FunnelTagsPort, FunnelUrlPort, FunnelWrite } from './ports';

export class FunnelNotFoundError extends Error {
  constructor(id: string) {
    super(`Funnel not found: ${id}`);
    this.name = 'FunnelNotFoundError';
  }
}

const auditFields = (f: FunnelRecord) => ({ name: f.name, description: f.description, url: f.url ? funnelUrlHref(f.url) : null });

// One audit field per key; the default key keeps the plain "tags" name.
export const tagAuditFields = (attributes: Attributes, defaultKey: string | null): Record<string, string> =>
  Object.fromEntries(Object.entries(attributes).map(([key, values]) => [key === defaultKey ? 'tags' : `tags.${key}`, values.join(', ')]));

export class ManageFunnelsService {
  constructor(
    private readonly repo: FunnelRepository,
    private readonly urls?: FunnelUrlPort,
    private readonly tags?: FunnelTagsPort,
  ) {}

  private async describe(records: FunnelRecord[]): Promise<FunnelSummary[]> {
    if (!this.tags || records.length === 0) return records.map((r) => ({ ...r, attributes: {}, tags: [] }));
    const [key, held] = await Promise.all([this.tags.defaultKey(), this.tags.attributesOf(records.map((r) => r.id))]);
    return records.map((r) => {
      const attributes = held.get(r.id) ?? {};
      return { ...r, attributes, tags: attributes[key] ?? [] };
    });
  }

  private async describeOne(record: FunnelRecord): Promise<FunnelSummary> {
    return (await this.describe([record]))[0];
  }

  // null when the caller sent no tags at all.
  private async tagPatch(input: { tags?: unknown; attributes?: Attributes }): Promise<Attributes | null> {
    if (input.tags === undefined && input.attributes === undefined) return null;
    if (!this.tags) throw new Error('Tags are not available here');
    const attributes = input.attributes ?? {};
    if (typeof attributes !== 'object' || Array.isArray(attributes)) throw new TagValidationError('attributes must map tag keys to lists of values');
    if (input.tags === undefined) return attributes;
    const key = await this.tags.defaultKey();
    if (Object.keys(attributes).some((k) => k.trim().toLowerCase() === key.toLowerCase())) {
      throw new TagValidationError(`Send "${key}" in either tags or attributes, not both`);
    }
    return { ...attributes, [key]: input.tags as string[] };
  }

  async previewTags(id: string, input: { tags?: unknown; attributes?: Attributes }): Promise<Array<{ field: string; before: string | null; after: string | null }>> {
    const patch = await this.tagPatch(input);
    if (!patch) return [];
    const [key, { before, after }] = await Promise.all([this.tags!.defaultKey(), this.tags!.plan(id, patch)]);
    const [old, next] = [tagAuditFields(before, key), tagAuditFields(after, key)];
    return [...new Set([...Object.keys(old), ...Object.keys(next)])]
      .map((field) => ({ field, before: old[field] ?? null, after: next[field] ?? null }))
      .filter((c) => c.before !== c.after);
  }

  private async resolveUrl(url: FunnelUrlInput | null, funnelId: string | null): Promise<FunnelUrlTarget | null> {
    if (url === null) return null;
    if (!this.urls) throw new Error('Funnel URLs are not available here');
    return this.urls.resolve(url, funnelId);
  }

  async list(): Promise<FunnelSummary[]> {
    return this.describe(await this.repo.list());
  }

  async get(id: string): Promise<FunnelSummary> {
    const funnel = await this.repo.findById(id);
    if (!funnel) throw new FunnelNotFoundError(id);
    return this.describeOne(funnel);
  }

  async create(input: { name: string; description?: string | null; tags?: unknown; attributes?: Attributes; url?: FunnelUrlInput | null }): Promise<FunnelSummary> {
    const name = (input.name ?? '').trim();
    if (!name) throw new Error('Name is required');
    const patch = (await this.tagPatch(input)) ?? {};
    await this.tags?.check(patch);
    const url = await this.resolveUrl(input.url ?? null, null);
    const record = await this.repo.create({ name, description: input.description?.trim() || null, ...(url ? { url } : {}) });
    if (Object.keys(patch).length > 0) await this.tags!.set(record.id, patch);
    const created = await this.describeOne(record);
    if (url) await this.urls?.changed();
    recordAudit({
      action: 'funnel.created',
      entityType: 'funnel',
      entityId: created.id,
      entityLabel: created.name,
      summary: `Created funnel "${created.name}"`,
      changes: diffFields({}, { ...auditFields(created), ...tagAuditFields(created.attributes, (await this.tags?.defaultKey()) ?? null) }),
    });
    return created;
  }

  async update(id: string, patch: FunnelPatch): Promise<FunnelSummary> {
    if (patch.name !== undefined && !patch.name.trim()) {
      throw new Error('name cannot be empty');
    }
    if (patch.name === undefined && patch.description === undefined && patch.tags === undefined && patch.attributes === undefined && patch.url === undefined) {
      throw new Error('At least one of name, description, tags, attributes or url is required');
    }
    const next: FunnelWrite = {};
    if (patch.name !== undefined) next.name = patch.name.trim();
    if (patch.description !== undefined) next.description = patch.description?.trim() || null;
    if (patch.url !== undefined) next.url = await this.resolveUrl(patch.url, id);
    const tagPatch = await this.tagPatch(patch);
    // Throws before anything is written.
    if (tagPatch) await this.tags!.plan(id, tagPatch);
    const before = await this.repo.findById(id);
    const previous = before && (await this.describeOne(before));
    const record = await this.repo.update(id, next);
    if (!record) throw new FunnelNotFoundError(id);
    if (tagPatch) await this.tags!.set(id, tagPatch);
    const updated = await this.describeOne(record);
    if (next.url !== undefined) await this.urls?.changed();
    const key = (await this.tags?.defaultKey()) ?? null;
    const fieldsOf = (f: FunnelSummary) => ({
      ...auditFields(f),
      ...Object.fromEntries(Object.keys(tagAuditFields({ ...previous?.attributes, ...updated.attributes }, key)).map((k) => [k, null])),
      ...tagAuditFields(f.attributes, key),
    });
    const changes = previous ? diffFields(fieldsOf(previous), fieldsOf(updated)) : [];
    if (changes.length > 0) {
      recordAudit({
        action: 'funnel.updated',
        entityType: 'funnel',
        entityId: id,
        entityLabel: updated.name,
        summary: `Updated funnel "${updated.name}"`,
        changes,
        context: { pageIds: (await auditFunnelBefore(id)).pageIds },
      });
    }
    return updated;
  }

  // Gives a funnel without an address its own one. Funnels that already had a first page are left alone.
  async assignDefaultUrl(id: string, addedPageId?: string): Promise<FunnelUrl | null> {
    const funnel = await this.repo.findById(id);
    if (!funnel || funnel.url || !this.urls) return null;
    const url = await this.urls.suggest(id, addedPageId);
    const updated = url && (await this.repo.update(id, { url }));
    if (!updated) return null;
    await this.urls.changed();
    recordAudit({
      action: 'funnel.updated',
      entityType: 'funnel',
      entityId: id,
      entityLabel: funnel.name,
      summary: `Gave funnel "${funnel.name}" its own URL`,
      changes: [{ field: 'url', before: null, after: updated.url ? funnelUrlHref(updated.url) : `/${url.path}` }],
      context: { pageIds: (await auditFunnelBefore(id)).pageIds },
    });
    return updated.url;
  }

  async remove(id: string): Promise<void> {
    const funnel = await auditFunnelBefore(id);
    const before = await auditPagesBefore(funnel.pageIds);
    const ok = await this.repo.delete(id);
    if (!ok) throw new FunnelNotFoundError(id);
    await this.urls?.changed();
    recordAudit({
      action: 'funnel.deleted',
      entityType: 'funnel',
      entityId: id,
      entityLabel: funnel.name,
      summary: `Deleted funnel "${funnel.name ?? id}"`,
      context: before,
    });
  }

  async duplicate(id: string, opts?: { clonePages?: boolean }): Promise<FunnelSummary> {
    const source = await this.repo.findById(id);
    if (!source) throw new FunnelNotFoundError(id);
    const record = await this.repo.duplicate(id, `${source.name} (Copy)`, opts);
    if (!record) throw new FunnelNotFoundError(id);
    await this.tags?.copy(id, record.id);
    const copy = await this.describeOne(record);
    recordAudit({
      action: 'funnel.duplicated',
      entityType: 'funnel',
      entityId: copy.id,
      entityLabel: copy.name,
      summary: `Duplicated funnel "${source.name}" as "${copy.name}"`,
      changes: [{ field: 'duplicatedFrom', before: null, after: id }],
      context: { pageIds: (await auditFunnelBefore(copy.id)).pageIds },
    });
    return copy;
  }
}
