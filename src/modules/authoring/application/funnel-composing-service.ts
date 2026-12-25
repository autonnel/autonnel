import { FunnelStepError, type Funnel } from '../domain/funnel';
import { checkoutEntryMessage, checkoutEntryOffDomain, findPostCheckoutCoverageViolation, postCheckoutCoverageMessage, type CoveragePage, type DomainRef } from '../domain/page-domains';
import type { FunnelRepositoryPort, PageExistencePort, DomainEventPort, FunnelPageCoveragePort } from './ports';
import { recordAudit } from '@/lib/audit/record';
import { auditPagesBefore } from '@/lib/audit/snapshot';
import type { AppendAuditAction } from '@/lib/audit/coalescing';
import type { AuditChange, AuditContextInput } from '@/lib/audit/types';

const stepPages = (funnel: Funnel) => [...new Set(funnel.steps.map((s) => s.pageId))];

function recordStepChange(funnel: Funnel, action: AppendAuditAction, summary: string, change: AuditChange, context: AuditContextInput): void {
  recordAudit({ action, entityType: 'funnel', entityId: funnel.id, entityLabel: funnel.name, summary, changes: [change], context });
}

interface Deps {
  funnels: FunnelRepositoryPort;
  pages: PageExistencePort;
  events: DomainEventPort;
  coverage?: FunnelPageCoveragePort;
  publisher?: { publish(funnel: Funnel): Promise<unknown> };
  /** Gives a new funnel its own address once its first page is in. Must not throw. */
  defaultUrl?: { assign(funnelId: string, addedPageId: string): Promise<void> };
}

export class FunnelComposingService {
  constructor(private readonly deps: Deps) {}

  async addStep(input: { funnelId: string; stepSlug: string; pageId: string }): Promise<void> {
    const funnel = await this.deps.funnels.load(input.funnelId);
    if (!funnel) throw new Error(`Funnel not found: ${input.funnelId}`);
    if (!(await this.deps.pages.exists(input.pageId))) throw new Error(`Referenced page not found: ${input.pageId}`);
    const events = funnel.addStep({ stepSlug: input.stepSlug, pageId: input.pageId });
    await this.assertPostCheckoutCoverage(funnel);
    await this.deps.funnels.save(funnel);
    await this.deps.publisher?.publish(funnel);
    await this.deps.events.publish(events);
    recordStepChange(funnel, 'funnel.step_added', `Added step "${input.stepSlug}" to funnel "${funnel.name}"`,
      { field: `steps.${input.stepSlug}`, before: null, after: input.pageId }, { pageIds: stepPages(funnel) });
    await this.deps.defaultUrl?.assign(funnel.id, input.pageId);
  }

  async removeStep(input: { funnelId: string; pageId: string }): Promise<void> {
    const funnel = await this.deps.funnels.load(input.funnelId);
    if (!funnel) throw new Error(`Funnel not found: ${input.funnelId}`);
    const before = await auditPagesBefore(stepPages(funnel));
    const slug = funnel.steps.find((s) => s.pageId === input.pageId)?.stepSlug ?? input.pageId;
    const events = funnel.removeStep(input.pageId);
    await this.assertPostCheckoutCoverage(funnel);
    await this.deps.funnels.save(funnel);
    await this.deps.publisher?.publish(funnel);
    await this.deps.events.publish(events);
    recordStepChange(funnel, 'funnel.step_removed', `Removed step "${slug}" from funnel "${funnel.name}"`,
      { field: `steps.${slug}`, before: input.pageId, after: null }, before);
  }

  // The new page must exist; the old one may already be deleted (replacing an orphaned step).
  async replaceStep(input: { funnelId: string; fromPageId: string; toPageId: string }): Promise<void> {
    const funnel = await this.deps.funnels.load(input.funnelId);
    if (!funnel) throw new Error(`Funnel not found: ${input.funnelId}`);
    if (!(await this.deps.pages.exists(input.toPageId))) throw new Error(`Referenced page not found: ${input.toPageId}`);
    const before = await auditPagesBefore(stepPages(funnel));
    const events = funnel.replaceStepPage({ fromPageId: input.fromPageId, toPageId: input.toPageId });
    await this.assertPostCheckoutCoverage(funnel);
    await this.deps.funnels.save(funnel);
    await this.deps.publisher?.publish(funnel);
    await this.deps.events.publish(events);
    const slug = funnel.steps.find((s) => s.pageId === input.toPageId)?.stepSlug ?? input.toPageId;
    recordStepChange(funnel, 'funnel.step_replaced', `Replaced the page of step "${slug}" in funnel "${funnel.name}"`,
      { field: `steps.${slug}`, before: input.fromPageId, after: input.toPageId },
      { ...before, pageIds: [...new Set([...(before.pageIds ?? []), input.toPageId])] });
  }

  async setStepSlug(input: { funnelId: string; pageId: string; stepSlug: string }): Promise<void> {
    const funnel = await this.deps.funnels.load(input.funnelId);
    if (!funnel) throw new Error(`Funnel not found: ${input.funnelId}`);
    const previous = funnel.steps.find((s) => s.pageId === input.pageId)?.stepSlug ?? null;
    const events = funnel.setStepSlug({ pageId: input.pageId, stepSlug: input.stepSlug });
    await this.assertPostCheckoutCoverage(funnel);
    await this.deps.funnels.save(funnel);
    await this.deps.publisher?.publish(funnel);
    await this.deps.events.publish(events);
    recordStepChange(funnel, 'funnel.step_slug_changed', `Renamed step "${previous}" to "${input.stepSlug}" in funnel "${funnel.name}"`,
      { field: `steps.${input.pageId}.stepSlug`, before: previous, after: input.stepSlug }, { pageIds: stepPages(funnel) });
  }

  async checkoutDomainIds(funnelId: string): Promise<string[]> {
    const funnel = await this.deps.funnels.load(funnelId);
    if (!funnel) throw new Error(`Funnel not found: ${funnelId}`);
    if (!this.deps.coverage) return [];
    const pages = await this.deps.coverage.coveragePages([...new Set(funnel.steps.map((s) => s.pageId))]);
    return [...new Set(pages.filter((p) => p.type === 'CHECKOUT').flatMap((p) => p.domains.map((d) => d.id)))];
  }

  // Checks a page that does not exist yet against the funnel, so a caller can refuse to create
  // it instead of leaving an orphan when addStep would fail. Nothing is saved.
  async assertCanAddNewPage(input: {
    funnelId: string;
    stepSlug: string;
    page: { name: string; type: string; domains: DomainRef[] };
  }): Promise<void> {
    const funnel = await this.deps.funnels.load(input.funnelId);
    if (!funnel) throw new Error(`Funnel not found: ${input.funnelId}`);
    if (funnel.steps.some((s) => s.stepSlug === input.stepSlug)) {
      throw new FunnelStepError(`stepSlug must be unique within funnel: "${input.stepSlug}"`);
    }
    if (!this.deps.coverage) return;
    const existing = await this.deps.coverage.coveragePages([...new Set(funnel.steps.map((s) => s.pageId))]);
    const candidate = { id: '', name: input.page.name, type: input.page.type.toUpperCase(), domains: input.page.domains };
    const violation = findPostCheckoutCoverageViolation([...existing, candidate]);
    if (violation) throw new FunnelStepError(postCheckoutCoverageMessage(violation));
    await this.assertUrlEntry(funnel, [...existing, candidate]);
  }

  private async assertPostCheckoutCoverage(funnel: Funnel): Promise<void> {
    if (!this.deps.coverage) return;
    const pageIds = [...new Set(funnel.steps.map((s) => s.pageId))];
    const pages = await this.deps.coverage.coveragePages(pageIds);
    const violation = findPostCheckoutCoverageViolation(pages);
    if (violation) throw new FunnelStepError(postCheckoutCoverageMessage(violation));
    await this.assertUrlEntry(funnel, pages);
  }

  // Pages that are not a step yet (a page about to be created) come after the existing ones.
  private async assertUrlEntry(funnel: Funnel, pages: CoveragePage[]): Promise<void> {
    const domain = await this.deps.coverage?.funnelUrlDomain?.(funnel.id);
    if (!domain) return;
    const order = new Map(funnel.steps.map((s, i) => [s.pageId, i]));
    const at = (p: CoveragePage) => order.get(p.id) ?? funnel.steps.length;
    const entry = checkoutEntryOffDomain([...pages].sort((a, b) => at(a) - at(b)), domain.id);
    if (entry) throw new FunnelStepError(checkoutEntryMessage(entry.name, domain.host));
  }
}
