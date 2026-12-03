import { Experiment, ExperimentArm, type ExperimentGoal } from '../domain/experiment';
import type { ArmDomainCoveragePort, ExperimentRepository, ExperimentWithArms } from './ports';
import { diffFields, recordAudit } from '@/lib/audit/record';
import type { AppendAuditAction } from '@/lib/audit/coalescing';
import type { AuditChange } from '@/lib/audit/types';

const armPages = (arms: ReadonlyArray<ExperimentArm>) => [...new Set(arms.flatMap((a) => (a.targetPageId ? [a.targetPageId] : [])))];

function recordExperiment(
  action: AppendAuditAction,
  funnelId: string,
  experiment: { id: string; name?: string | null },
  summary: string,
  changes: AuditChange[] = [],
  pageIds: string[] = [],
): void {
  recordAudit({
    action,
    entityType: 'experiment',
    entityId: experiment.id,
    entityLabel: experiment.name ?? null,
    summary,
    changes,
    context: { funnelIds: [funnelId], pageIds },
  });
}

export class ExperimentNotFoundError extends Error {
  constructor(funnelId: string) {
    super(`Experiment not found for funnel: ${funnelId}`);
    this.name = 'ExperimentNotFoundError';
  }
}

export class ArmDomainCoverageError extends Error {
  constructor(pageName: string, missing: string[]) {
    super(`Variant page "${pageName}" must be on every domain of the entry page; missing: ${missing.join(', ')}`);
    this.name = 'ArmDomainCoverageError';
  }
}

export class ManageExperimentService {
  constructor(
    private readonly repo: ExperimentRepository,
    private readonly armCoverage?: ArmDomainCoveragePort,
  ) {}

  get(funnelId: string): Promise<ExperimentWithArms | null> {
    return this.repo.findByFunnel(funnelId);
  }

  async create(funnelId: string, input: { name: string; goal: ExperimentGoal }): Promise<ExperimentWithArms> {
    if (!input.name) throw new Error('Experiment name is required');
    const existingId = await this.repo.findExperimentIdByFunnel(funnelId);
    if (existingId) throw new ExperimentExistsError(funnelId);

    const created = await this.repo.create({ funnelId, name: input.name, goal: input.goal });
    const experimentId = created.experiment.id;

    await this.repo.addArm(
      ExperimentArm.create({
        experimentId,
        name: 'Control',
        weight: 50,
        isControl: true,
        targetFunnelId: funnelId,
        order: 0,
      }),
    );
    const result = await this.repo.addArm(
      ExperimentArm.create({
        experimentId,
        name: 'Variant B',
        weight: 50,
        isControl: false,
        targetFunnelId: funnelId,
        order: 1,
      }),
    );
    recordExperiment('experiment.created', funnelId, result.experiment, `Created experiment "${input.name}"`,
      diffFields({}, { name: input.name, goal: input.goal.kind }));
    return result;
  }

  async update(
    funnelId: string,
    patch: {
      name?: string;
      goal?: ExperimentGoal;
      action?: 'start' | 'conclude';
      winnerArmId?: string;
    },
  ): Promise<ExperimentWithArms> {
    const loaded = await this.repo.findByFunnel(funnelId);
    if (!loaded) throw new ExperimentNotFoundError(funnelId);
    const { experiment, arms } = loaded;
    const before = { name: experiment.name, goal: JSON.stringify(experiment.goal), status: experiment.status };

    if (patch.name !== undefined) {
      if (!patch.name) throw new Error('Experiment name is required');
      experiment.name = patch.name;
    }
    if (patch.goal !== undefined) experiment.goal = patch.goal;

    if (patch.action === 'start') {
      experiment.start();
    } else if (patch.action === 'conclude') {
      if (!patch.winnerArmId) throw new Error('winnerArmId is required to conclude');
      experiment.conclude(patch.winnerArmId, arms.map((a) => a.id));
    }

    const result = await this.repo.updateExperiment(experiment, {
      justStarted: patch.action === 'start',
      justConcluded: patch.action === 'conclude',
    });
    const label = `"${experiment.name}"`;
    const edits = diffFields({ name: before.name, goal: before.goal }, { name: experiment.name, goal: JSON.stringify(experiment.goal) });
    if (edits.length > 0) recordExperiment('experiment.updated', funnelId, experiment, `Updated experiment ${label}`, edits);
    if (experiment.status !== before.status) {
      const status = { field: 'status', before: before.status, after: experiment.status };
      if (patch.action === 'conclude') {
        const winner = arms.find((a) => a.id === experiment.winnerArmId)?.name ?? experiment.winnerArmId;
        recordExperiment('experiment.concluded', funnelId, experiment, `Concluded experiment ${label} with winner "${winner}"`,
          [status, { field: 'winner', before: null, after: winner }]);
      } else {
        recordExperiment('experiment.started', funnelId, experiment, `Started experiment ${label}`, [status]);
      }
    }
    return result;
  }

  async remove(funnelId: string): Promise<void> {
    const id = await this.repo.findExperimentIdByFunnel(funnelId);
    if (!id) throw new ExperimentNotFoundError(funnelId);
    await this.repo.deleteExperiment(id);
    recordExperiment('experiment.deleted', funnelId, { id }, 'Deleted experiment');
  }

  async addArm(
    funnelId: string,
    input: { name: string; weight: number; targetFunnelId?: string; targetPageId?: string },
  ): Promise<ExperimentWithArms> {
    const loaded = await this.repo.findByFunnel(funnelId);
    if (!loaded) throw new ExperimentNotFoundError(funnelId);
    if (this.armCoverage && (input.targetPageId || input.targetFunnelId)) {
      const gap = await this.armCoverage.missingHostsForArm(funnelId, {
        targetPageId: input.targetPageId,
        targetFunnelId: input.targetFunnelId,
      });
      if (gap && gap.missing.length > 0) throw new ArmDomainCoverageError(gap.pageName, gap.missing);
    }
    const order = loaded.arms.reduce((max, a) => Math.max(max, a.order), -1) + 1;
    const arm = ExperimentArm.create({
      experimentId: loaded.experiment.id,
      name: input.name,
      weight: input.weight,
      targetFunnelId: input.targetFunnelId ?? null,
      targetPageId: input.targetPageId ?? null,
      order,
    });
    const result = await this.repo.addArm(arm);
    recordExperiment('experiment.arm_added', funnelId, result.experiment, `Added arm "${arm.name}"`,
      [{ field: `arms.${arm.name}`, before: null, after: `weight ${arm.weight}` }], armPages([arm]));
    return result;
  }

  async updateArm(
    funnelId: string,
    input: { armId: string; name?: string; weight?: number },
  ): Promise<ExperimentWithArms> {
    const loaded = await this.repo.findByFunnel(funnelId);
    if (!loaded) throw new ExperimentNotFoundError(funnelId);
    const arm = loaded.arms.find((a) => a.id === input.armId);
    if (!arm) throw new ExperimentNotFoundError(funnelId);
    const before = { name: arm.name, weight: arm.weight };
    arm.applyEdit({ name: input.name, weight: input.weight });
    const result = await this.repo.updateArm(arm);
    recordExperiment('experiment.arm_updated', funnelId, loaded.experiment, `Updated arm "${arm.name}"`,
      diffFields(before, { name: arm.name, weight: arm.weight }).map((c) => ({ ...c, field: `arms.${before.name}.${c.field}` })), armPages([arm]));
    return result;
  }

  async removeArm(funnelId: string, armId: string): Promise<ExperimentWithArms> {
    const loaded = await this.repo.findByFunnel(funnelId);
    if (!loaded) throw new ExperimentNotFoundError(funnelId);
    const arm = loaded.arms.find((a) => a.id === armId);
    if (!arm) throw new ExperimentNotFoundError(funnelId);
    const result = await this.repo.deleteArm(armId);
    recordExperiment('experiment.arm_removed', funnelId, loaded.experiment, `Removed arm "${arm.name}"`,
      [{ field: `arms.${arm.name}`, before: `weight ${arm.weight}`, after: null }], armPages([arm]));
    return result;
  }
}

export class ExperimentExistsError extends Error {
  constructor(funnelId: string) {
    super(`An experiment already exists for funnel: ${funnelId}`);
    this.name = 'ExperimentExistsError';
  }
}
