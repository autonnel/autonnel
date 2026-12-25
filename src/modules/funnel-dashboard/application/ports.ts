import type { FunnelScript } from '../domain/funnel-script';
import type { FunnelUrl, FunnelUrlInput, FunnelUrlTarget } from '@/lib/funnels/funnel-url';
import type { Attributes } from '@/lib/tags/filter';
import type { Experiment, ExperimentArm, ExperimentGoal } from '../domain/experiment';

export interface FunnelRecord {
  id: string;
  name: string;
  description: string | null;
  /** The funnel's own address; null means its first page's address is used. */
  url: FunnelUrl | null;
  createdAt: Date;
  updatedAt: Date;
}

export interface FunnelSummary extends FunnelRecord {
  attributes: Attributes;
  /** Values of the default key. */
  tags: string[];
}

export interface FunnelPatch {
  name?: string;
  description?: string | null;
  /** Shorthand for the default key. */
  tags?: string[];
  /** Replaces only the keys sent. */
  attributes?: Attributes;
  url?: FunnelUrlInput | null;
}

export type FunnelWrite = Omit<FunnelPatch, 'url' | 'tags' | 'attributes'> & { url?: FunnelUrlTarget | null };

export interface FunnelTagsPort {
  defaultKey(): Promise<string>;
  attributesOf(ids: readonly string[]): Promise<Map<string, Attributes>>;
  /** Validates the tags of a funnel not created yet. */
  check(next: Attributes): Promise<void>;
  plan(id: string, patch: Attributes): Promise<{ before: Attributes; after: Attributes }>;
  set(id: string, patch: Attributes): Promise<Attributes>;
  copy(fromId: string, toId: string): Promise<void>;
}

export interface FunnelUrlPort {
  /** Normalizes and checks an address for this funnel (null: not created yet); throws FunnelUrlError. */
  resolve(url: FunnelUrlInput, funnelId: string | null): Promise<FunnelUrlTarget>;
  /**
   * A free path that follows the first page's domain; null when no page can open it or a path is stored already.
   * With addedPageId: only when that page is the funnel's only landing or checkout page.
   */
  suggest(funnelId: string, addedPageId?: string): Promise<FunnelUrlTarget | null>;
  /** Drops cached storefront lookups. */
  changed(): Promise<void>;
}

export interface FunnelRepository {
  list(): Promise<FunnelRecord[]>;
  findById(id: string): Promise<FunnelRecord | null>;
  create(input: { name: string; description: string | null; url?: FunnelUrlTarget | null }): Promise<FunnelRecord>;
  update(id: string, patch: FunnelWrite): Promise<FunnelRecord | null>;
  delete(id: string): Promise<boolean>;
  duplicate(id: string, name: string, opts?: { clonePages?: boolean }): Promise<FunnelRecord | null>;
}

export interface FunnelScriptRepository {
  listByFunnel(funnelId: string): Promise<FunnelScript[]>;
  findById(id: string): Promise<FunnelScript | null>;
  create(script: FunnelScript): Promise<FunnelScript>;
  update(script: FunnelScript): Promise<FunnelScript>;
  delete(id: string): Promise<void>;
}

export interface ExperimentWithArms {
  experiment: Experiment;
  arms: ExperimentArm[];
  labels: Record<string, string>;
}

export interface ExperimentRepository {
  findByFunnel(funnelId: string): Promise<ExperimentWithArms | null>;
  findExperimentIdByFunnel(funnelId: string): Promise<string | null>;
  findStartedAt(experimentId: string): Promise<Date | null>;
  create(input: { funnelId: string; name: string; goal: ExperimentGoal }): Promise<ExperimentWithArms>;
  updateExperiment(
    exp: Experiment,
    opts?: { justStarted?: boolean; justConcluded?: boolean },
  ): Promise<ExperimentWithArms>;
  deleteExperiment(experimentId: string): Promise<void>;
  addArm(arm: ExperimentArm): Promise<ExperimentWithArms>;
  updateArm(arm: ExperimentArm): Promise<ExperimentWithArms>;
  deleteArm(armId: string): Promise<ExperimentWithArms>;
}

export interface ArmDomainCoveragePort {
  missingHostsForArm(
    funnelId: string,
    target: { targetPageId?: string; targetFunnelId?: string },
  ): Promise<{ pageName: string; missing: string[] } | null>;
  // Compares the changed pages' domain sets before and after (page id -> domains, supplied by the
  // caller because the write may already be applied); reports only hosts the change newly leaves uncovered.
  gapAfterPageDomainChange(
    before: Map<string, Array<{ id: string; host: string }>>,
    after: Map<string, Array<{ id: string; host: string }>>,
  ): Promise<{ pageName: string; missing: string[] } | null>;
}

export interface AbTestAssignmentRepository {
  find(experimentId: string, trackingId: string): Promise<string | null>;
  assign(experimentId: string, trackingId: string, armId: string): Promise<void>;
}

export interface ArmCounts {
  armId: string;
  entered: number;
  converted: number;
}

export interface ExperimentResultsReadPort {
  countByArm(input: {
    experimentId: string;
    armIds: string[];
    since: Date | null;
    goal: { kind: 'order' } | { kind: 'step_reached'; stepId: string };
  }): Promise<ArmCounts[]>;
}
