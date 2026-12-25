import type { DomainEvent } from '../domain/page';
import type { Funnel } from '../domain/funnel';
import type { CoveragePage } from '../domain/page-domains';

export interface FunnelRepositoryPort {
  load(funnelId: string): Promise<Funnel | null>;
  save(funnel: Funnel): Promise<void>;
  lastPublishedVersion(funnelId: string): Promise<number | null>;
}

export interface PageExistencePort {
  exists(pageId: string): Promise<boolean>;
}

export interface DomainEventPort {
  publish(events: DomainEvent[]): Promise<void>;
}

export interface FunnelPageCoveragePort {
  coveragePages(pageIds: string[]): Promise<CoveragePage[]>;
  /** Domain of the funnel's own URL, if it has one. */
  funnelUrlDomain?(funnelId: string): Promise<{ id: string; host: string } | null>;
}
