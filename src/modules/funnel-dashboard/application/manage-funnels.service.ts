import { normalizeTags } from '@/lib/funnels/tags';
import { diffFields, recordAudit } from '@/lib/audit/record';
import { auditFunnelBefore, auditPagesBefore } from '@/lib/audit/snapshot';
import type { FunnelPatch, FunnelRepository, FunnelSummary } from './ports';

export class FunnelNotFoundError extends Error {
  constructor(id: string) {
    super(`Funnel not found: ${id}`);
    this.name = 'FunnelNotFoundError';
  }
}

const auditFields = (f: FunnelSummary) => ({ name: f.name, description: f.description, tags: f.tags.join(', ') });

export class ManageFunnelsService {
  constructor(private readonly repo: FunnelRepository) {}

  list(): Promise<FunnelSummary[]> {
    return this.repo.list();
  }

  async get(id: string): Promise<FunnelSummary> {
    const funnel = await this.repo.findById(id);
    if (!funnel) throw new FunnelNotFoundError(id);
    return funnel;
  }

  async create(input: { name: string; description?: string | null; tags?: unknown }): Promise<FunnelSummary> {
    const name = (input.name ?? '').trim();
    if (!name) throw new Error('Name is required');
    const created = await this.repo.create({ name, description: input.description?.trim() || null, tags: normalizeTags(input.tags ?? []) });
    recordAudit({
      action: 'funnel.created',
      entityType: 'funnel',
      entityId: created.id,
      entityLabel: created.name,
      summary: `Created funnel "${created.name}"`,
      changes: diffFields({}, { ...auditFields(created), tags: created.tags.join(', ') || null }),
    });
    return created;
  }

  async update(id: string, patch: FunnelPatch): Promise<FunnelSummary> {
    if (patch.name !== undefined && !patch.name.trim()) {
      throw new Error('name cannot be empty');
    }
    if (patch.name === undefined && patch.description === undefined && patch.tags === undefined) {
      throw new Error('At least one of name, description or tags is required');
    }
    const next: FunnelPatch = {};
    if (patch.name !== undefined) next.name = patch.name.trim();
    if (patch.description !== undefined) next.description = patch.description?.trim() || null;
    if (patch.tags !== undefined) next.tags = normalizeTags(patch.tags);
    const previous = await this.repo.findById(id);
    const updated = await this.repo.update(id, next);
    if (!updated) throw new FunnelNotFoundError(id);
    const changes = previous ? diffFields(auditFields(previous), auditFields(updated)) : [];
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

  async remove(id: string): Promise<void> {
    const funnel = await auditFunnelBefore(id);
    const before = await auditPagesBefore(funnel.pageIds);
    const ok = await this.repo.delete(id);
    if (!ok) throw new FunnelNotFoundError(id);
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
    const copy = await this.repo.duplicate(id, `${source.name} (Copy)`, opts);
    if (!copy) throw new FunnelNotFoundError(id);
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
