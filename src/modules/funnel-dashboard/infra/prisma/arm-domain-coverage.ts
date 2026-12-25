import { orderStepsByWorkflow } from '@/lib/funnel-step-order';
import { FUNNEL_URL_SELECT, type FunnelUrlRow } from '@/lib/funnels/funnel-url';
import type { ArmDomainCoveragePort } from '../../application/ports';

type Client = ReturnType<typeof import('../../../platform/infra/prisma-tenant-extension').getTenantPrisma>;

function stepsOf(raw: unknown): Array<{ pageId: string }> {
  if (!Array.isArray(raw)) return [];
  return (raw as Array<{ pageId?: unknown }>).filter((s): s is { pageId: string } => typeof s?.pageId === 'string');
}

interface DomainHost { id: string; host: string }

const withDomain = (domains: DomainHost[], extra: DomainHost | null): DomainHost[] =>
  extra && !domains.some((d) => d.id === extra.id) ? [...domains, extra] : domains;

function missingHosts(entry: Array<{ id: string; host: string }>, variant: Array<{ id: string }>): string[] {
  const have = new Set(variant.map((d) => d.id));
  return entry.filter((d) => !have.has(d.id)).map((d) => d.host);
}

export class PrismaArmDomainCoverage implements ArmDomainCoveragePort {
  constructor(private readonly db: Client) {}

  async missingHostsForArm(
    funnelId: string,
    target: { targetPageId?: string; targetFunnelId?: string },
  ): Promise<{ pageName: string; missing: string[] } | null> {
    const entryId = await this.entryPageId(funnelId);
    const targetId = target.targetPageId ?? (target.targetFunnelId ? await this.entryPageId(target.targetFunnelId) : null);
    if (!entryId || !targetId || entryId === targetId) return null;
    const [entry, variant, urlDomain] = await Promise.all([this.pageDomains(entryId), this.pageDomains(targetId), this.urlDomain(funnelId)]);
    const missing = missingHosts(withDomain(entry.domains, urlDomain), variant.domains);
    return missing.length > 0 ? { pageName: variant.name, missing } : null;
  }

  // Visitors opening the funnel at its URL are split only among variants attached to that domain.
  async gapForFunnelUrl(funnelId: string, domain: DomainHost): Promise<{ pageName: string; missing: string[] } | null> {
    const experiments = await this.db.experiment.findMany({
      where: { funnelId },
      select: {
        funnelId: true,
        status: true,
        winnerArmId: true,
        arms: { where: { isControl: false }, select: { id: true, targetPageId: true, targetFunnelId: true } },
      },
    });
    const entryId = await this.entryPageId(funnelId);
    for (const exp of experiments) {
      const arms = exp.status === 'concluded' ? exp.arms.filter((a) => a.id === exp.winnerArmId) : exp.arms;
      for (const arm of arms) {
        if (arm.targetFunnelId === funnelId) continue;
        const targetId = arm.targetPageId ?? (arm.targetFunnelId ? await this.entryPageId(arm.targetFunnelId) : null);
        if (!targetId || targetId === entryId) continue;
        const variant = await this.pageDomains(targetId);
        if (!variant.domains.some((d) => d.id === domain.id)) return { pageName: variant.name, missing: [domain.host] };
      }
    }
    return null;
  }

  async gapAfterPageDomainChange(
    before: Map<string, Array<{ id: string; host: string }>>,
    after: Map<string, Array<{ id: string; host: string }>>,
  ): Promise<{ pageName: string; missing: string[] } | null> {
    if (after.size === 0) return null;
    const experiments = await this.db.experiment.findMany({
      select: {
        funnelId: true,
        status: true,
        winnerArmId: true,
        arms: { where: { isControl: false }, select: { id: true, targetPageId: true, targetFunnelId: true } },
      },
    });
    const entries = new Map<string, string | null>();
    const entryOf = async (funnelId: string) => {
      if (!entries.has(funnelId)) entries.set(funnelId, await this.entryPageId(funnelId));
      return entries.get(funnelId)!;
    };
    for (const exp of experiments) {
      const arms = exp.status === 'concluded' ? exp.arms.filter((a) => a.id === exp.winnerArmId) : exp.arms;
      for (const arm of arms) {
        if (arm.targetFunnelId === exp.funnelId) continue;
        const entryId = await entryOf(exp.funnelId);
        const targetId = arm.targetPageId ?? (arm.targetFunnelId ? await entryOf(arm.targetFunnelId) : null);
        if (!entryId || !targetId || entryId === targetId) continue;
        if (!after.has(entryId) && !after.has(targetId)) continue;
        const [entry, variant, urlDomain] = await Promise.all([this.pageDomains(entryId), this.pageDomains(targetId), this.urlDomain(exp.funnelId)]);
        const side = (snapshot: typeof after, id: string, live: Array<{ id: string; host: string }>) => snapshot.get(id) ?? live;
        const had = new Set(missingHosts(withDomain(side(before, entryId, entry.domains), urlDomain), side(before, targetId, variant.domains)));
        const missing = missingHosts(withDomain(side(after, entryId, entry.domains), urlDomain), side(after, targetId, variant.domains));
        if (missing.some((h) => !had.has(h))) return { pageName: variant.name, missing };
      }
    }
    return null;
  }

  private async urlDomain(funnelId: string): Promise<DomainHost | null> {
    const row = (await this.db.funnel.findFirst({ where: { id: funnelId }, select: FUNNEL_URL_SELECT })) as FunnelUrlRow | null;
    return (row?.urlPath && row.urlDomain) || null;
  }

  private async entryPageId(funnelId: string): Promise<string | null> {
    const funnel = await this.db.funnel.findFirst({ where: { id: funnelId }, select: { steps: true } });
    const steps = stepsOf(funnel?.steps);
    if (steps.length === 0) return null;
    const pages = await this.db.page.findMany({
      where: { id: { in: steps.map((s) => s.pageId) } },
      select: { id: true, type: true },
    });
    const types = new Map(pages.map((p) => [p.id, p.type]));
    return orderStepsByWorkflow(steps, types)[0]?.pageId ?? null;
  }

  private async pageDomains(pageId: string): Promise<{ name: string; domains: Array<{ id: string; host: string }> }> {
    const page = await this.db.page.findFirst({
      where: { id: pageId },
      select: { name: true, domains: { select: { domain: { select: { id: true, host: true } } } } },
    });
    return { name: page?.name ?? '', domains: (page?.domains ?? []).map((d) => d.domain) };
  }
}
