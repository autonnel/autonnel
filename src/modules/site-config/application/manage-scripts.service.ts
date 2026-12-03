import { GlobalScript } from '../domain/global-script';
import type { GlobalScriptRepository } from './ports';
import { auditHashOrNull, recordDomainSettings } from '@/lib/audit/snapshot';

const scriptFields = (s: GlobalScript, name = s.name) => ({
  [`customCode.${name}.name`]: s.name,
  [`customCode.${name}.position`]: s.position,
  [`customCode.${name}.enabled`]: s.enabled,
  [`customCode.${name}.order`]: s.order,
  [`customCode.${name}.content`]: auditHashOrNull(s.content),
});

// Every operation is scoped to one domain: a script id from another domain is "not found".
export class ManageScriptsService {
  constructor(
    private readonly repo: GlobalScriptRepository,
    private readonly tenantId: () => string,
    private readonly onChange?: (tenantId: string) => Promise<void>,
  ) {}

  async list(domainId: string): Promise<GlobalScript[]> {
    return this.repo.list(domainId);
  }

  async create(domainId: string, input: {
    name: string;
    content: string;
    position: string;
    enabled?: boolean;
    order?: number;
  }): Promise<GlobalScript> {
    const script = GlobalScript.create({ tenantId: this.tenantId(), ...input, domainId });
    const created = await this.repo.create(script);
    await this.onChange?.(this.tenantId());
    await recordDomainSettings(domainId, {}, scriptFields(created));
    return created;
  }

  async update(
    domainId: string,
    id: string,
    patch: { name?: string; content?: string; position?: string; enabled?: boolean; order?: number },
  ): Promise<GlobalScript> {
    const existing = await this.find(domainId, id);
    const before = scriptFields(existing);
    const name = existing.name;
    existing.applyEdit(patch);
    const updated = await this.repo.update(existing);
    await this.onChange?.(this.tenantId());
    await recordDomainSettings(domainId, before, scriptFields(updated, name));
    return updated;
  }

  async remove(domainId: string, id: string): Promise<void> {
    const existing = await this.find(domainId, id);
    await this.repo.delete(id);
    await this.onChange?.(this.tenantId());
    await recordDomainSettings(domainId, scriptFields(existing), {});
  }

  private async find(domainId: string, id: string): Promise<GlobalScript> {
    const existing = await this.repo.findById(id);
    if (!existing || existing.domainId !== domainId) throw new ScriptNotFoundError(id);
    return existing;
  }
}

export class ScriptNotFoundError extends Error {
  constructor(id: string) {
    super(`Script not found: ${id}`);
    this.name = 'ScriptNotFoundError';
  }
}
