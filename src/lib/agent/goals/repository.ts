import { getTenantPrisma } from '@/modules/platform/infra/prisma-tenant-extension';
import { auditOnlyRead, diffFields, recordAudit } from '@/lib/audit/record';
import { getCurrentTenantId } from '@/lib/tenant/context';
import { invalidateEventTriggers } from '../watches/event-index';
import { recordWatchCreated, recordWatchDeleted, toWatchView, watchCreateData, type WatchCreateInput } from '../watches/repository';
import type { WatchView } from '../watches/types';

export const GOAL_LIMIT = 20;
export const GOAL_TEXT_MAX = 500;
export const REVIEW_NOTE_MAX = 1000;
export const REVIEW_INTERVAL_MS = 24 * 3600_000;
export const REVIEW_CLAIM_MS = 15 * 60_000;
export const REVIEWS_PER_GOAL_PER_DAY = 4;
export const MIN_TRIGGERED_REVIEW_GAP_MS = 3600_000;

export type GoalStatus = 'active' | 'paused';
export type GoalReviewState = 'ok' | 'no_model' | 'budget' | 'error';
export type GoalReviewReason = 'daily' | 'errors' | 'paused' | 'alerts' | 'resumed';
export type ReviewTriggerReason = Exclude<GoalReviewReason, 'daily' | 'resumed'>;

export interface GoalView {
  id: string;
  ownerId: string;
  conversationId: string | null;
  text: string;
  status: GoalStatus;
  reviewDueAt: string | null;
  reviewReason: GoalReviewReason | null;
  lastReviewAt: string | null;
  lastReviewNote: string | null;
  reviewState: GoalReviewState;
  createdAt: string;
}

export interface GoalCreateInput {
  ownerId: string;
  conversationId: string | null;
  text: string;
  now: Date;
  watchLimit: number;
}

export type GoalWatchInput = Omit<WatchCreateInput, 'ownerId' | 'goalId' | 'managedBy'>;

export class GoalLimitError extends Error {}

const iso = (d: Date | null | undefined) => (d ? new Date(d).toISOString() : null);

const toGoalView = (r: any): GoalView => ({
  id: r.id,
  ownerId: r.ownerId,
  conversationId: r.conversationId ?? null,
  text: r.text,
  status: r.status as GoalStatus,
  reviewDueAt: iso(r.reviewDueAt),
  reviewReason: (r.reviewReason ?? null) as GoalReviewReason | null,
  lastReviewAt: iso(r.lastReviewAt),
  lastReviewNote: r.lastReviewNote ?? null,
  reviewState: (r.reviewState ?? 'ok') as GoalReviewState,
  createdAt: new Date(r.createdAt).toISOString(),
});

const goalEntity = (g: GoalView) => ({ entityType: 'goal', entityId: g.id, entityLabel: g.text });

export class GoalRepository {
  constructor(private readonly db: any) {}

  // The goal and its watches are written together: a limit hit by any of them writes nothing.
  async create(input: GoalCreateInput, watches: GoalWatchInput[]): Promise<{ goal: GoalView; watches: WatchView[] }> {
    const created = await this.db.$transaction(async (tx: any) => {
      if ((await tx.agentGoal.count({ where: { status: 'active' } })) >= GOAL_LIMIT) {
        throw new GoalLimitError(`This store already has ${GOAL_LIMIT} active goals. Delete one first.`);
      }
      const existing = await tx.agentWatch.count();
      if (existing + watches.length > input.watchLimit) {
        throw new GoalLimitError(
          `This store allows ${input.watchLimit} watches and has ${existing}; this goal needs ${watches.length} more. Delete some first.`,
        );
      }
      const goal = await tx.agentGoal.create({
        data: {
          ownerId: input.ownerId,
          conversationId: input.conversationId,
          text: input.text.slice(0, GOAL_TEXT_MAX),
          status: 'active',
          reviewDueAt: new Date(input.now.getTime() + REVIEW_INTERVAL_MS),
          reviewReason: 'daily',
        },
      });
      const rows = [];
      for (const w of watches) {
        rows.push(await tx.agentWatch.create({ data: watchCreateData({ ...w, ownerId: input.ownerId, goalId: goal.id, managedBy: 'agent' }) }));
      }
      return { goal: toGoalView(goal), watches: rows.map(toWatchView) };
    });
    await invalidateEventTriggers(getCurrentTenantId());
    recordAudit({
      ...goalEntity(created.goal),
      action: 'goal.created',
      summary: `Started goal ${created.goal.text}`,
      changes: diffFields({}, { text: created.goal.text, ownerId: created.goal.ownerId, watches: created.watches.map((w: WatchView) => w.name).join(', ') }),
    });
    for (const w of created.watches) recordWatchCreated(w);
    return created;
  }

  async get(id: string): Promise<GoalView | null> {
    const row = await this.db.agentGoal.findFirst({ where: { id } });
    return row ? toGoalView(row) : null;
  }

  async list(filter: { ownerId?: string; status?: GoalStatus } = {}): Promise<GoalView[]> {
    const where = {
      ...(filter.ownerId ? { ownerId: filter.ownerId } : {}),
      ...(filter.status ? { status: filter.status } : {}),
    };
    const rows = await this.db.agentGoal.findMany({ where, orderBy: { createdAt: 'desc' } });
    return rows.map(toGoalView);
  }

  // A triggered review: due now unless one is already due or the last review is under an hour old,
  // at most REVIEWS_PER_GOAL_PER_DAY per site day.
  async markReviewDue(goalId: string, reason: ReviewTriggerReason, now: Date, day: string): Promise<boolean> {
    const notDue = { OR: [{ reviewDueAt: null }, { reviewDueAt: { gt: now } }] };
    const rested = { OR: [{ lastReviewAt: null }, { lastReviewAt: { lte: new Date(now.getTime() - MIN_TRIGGERED_REVIEW_GAP_MS) } }] };
    const sameDay = await this.db.agentGoal.updateMany({
      where: { id: goalId, status: 'active', reviewDay: day, reviewsOnDay: { lt: REVIEWS_PER_GOAL_PER_DAY }, AND: [notDue, rested] },
      data: { reviewDueAt: now, reviewReason: reason, reviewsOnDay: { increment: 1 } },
    });
    if (sameDay.count === 1) return true;
    const newDay = await this.db.agentGoal.updateMany({
      where: { id: goalId, status: 'active', AND: [notDue, rested, { OR: [{ reviewDay: null }, { reviewDay: { not: day } }] }] },
      data: { reviewDueAt: now, reviewReason: reason, reviewDay: day, reviewsOnDay: 1 },
    });
    return newDay.count === 1;
  }

  // Moving reviewDueAt forward is the claim: a second tick no longer finds the goal due.
  async claimDueReview(now: Date): Promise<GoalView | null> {
    const due = await this.db.agentGoal.findMany({
      where: { status: 'active', reviewDueAt: { lte: now } },
      orderBy: { reviewDueAt: 'asc' },
      take: 5,
      select: { id: true, reviewDueAt: true },
    });
    for (const { id, reviewDueAt } of due as Array<{ id: string; reviewDueAt: Date }>) {
      const res = await this.db.agentGoal.updateMany({
        where: { id, status: 'active', reviewDueAt },
        data: { reviewDueAt: new Date(now.getTime() + REVIEW_CLAIM_MS) },
      });
      if (res.count === 1) return this.get(id);
    }
    return null;
  }

  async finishReview(
    id: string,
    patch: { at: Date; state: GoalReviewState; note?: string; reviewDueAt?: Date },
  ): Promise<GoalView | null> {
    const res = await this.db.agentGoal.updateMany({
      where: { id },
      data: {
        reviewState: patch.state,
        reviewDueAt: patch.reviewDueAt ?? new Date(patch.at.getTime() + REVIEW_INTERVAL_MS),
        reviewReason: 'daily',
        ...(patch.state === 'ok' ? { lastReviewAt: patch.at } : {}),
        ...(patch.note !== undefined ? { lastReviewNote: patch.note.slice(0, REVIEW_NOTE_MAX) } : {}),
      },
    });
    return res.count === 1 ? this.get(id) : null;
  }

  async setStatus(id: string, status: GoalStatus): Promise<boolean> {
    const res = await this.db.agentGoal.updateMany({ where: { id }, data: { status } });
    return res.count === 1;
  }

  // Paused goals whose owner's access is due to be checked again; reviewDueAt doubles as the next check time.
  async pausedForAccessCheck(now: Date, limit: number): Promise<GoalView[]> {
    const rows = await this.db.agentGoal.findMany({
      where: { status: 'paused', OR: [{ reviewDueAt: null }, { reviewDueAt: { lte: now } }] },
      orderBy: { reviewDueAt: 'asc' },
      take: limit,
    });
    return rows.map(toGoalView);
  }

  async deferAccessCheck(id: string, until: Date): Promise<boolean> {
    const res = await this.db.agentGoal.updateMany({ where: { id, status: 'paused' }, data: { reviewDueAt: until } });
    return res.count === 1;
  }

  // 'limit' when the store already has GOAL_LIMIT active goals; null when the goal is gone or not paused.
  async resume(id: string, now: Date): Promise<GoalView | 'limit' | null> {
    if ((await this.db.agentGoal.count({ where: { status: 'active' } })) >= GOAL_LIMIT) return 'limit';
    const res = await this.db.agentGoal.updateMany({
      where: { id, status: 'paused' },
      data: { status: 'active', reviewDueAt: now, reviewReason: 'resumed' },
    });
    return res.count === 1 ? this.get(id) : null;
  }

  async setConversation(id: string, conversationId: string): Promise<boolean> {
    const res = await this.db.agentGoal.updateMany({ where: { id }, data: { conversationId } });
    return res.count === 1;
  }

  // Deletes the goal with its watches.
  async remove(id: string): Promise<boolean> {
    const goal = await this.get(id);
    if (!goal) return false;
    const watches = await auditOnlyRead(
      async () => ((await this.db.agentWatch.findMany({ where: { goalId: id } })) as unknown[]).map(toWatchView),
      [] as WatchView[],
    );
    const deleted = await this.db.$transaction(async (tx: any) => {
      await tx.agentWatch.deleteMany({ where: { goalId: id } });
      return (await tx.agentGoal.deleteMany({ where: { id } })).count;
    });
    if (deleted === 0) return false;
    await invalidateEventTriggers(getCurrentTenantId());
    for (const w of watches) recordWatchDeleted(w);
    recordAudit({ ...goalEntity(goal), action: 'goal.deleted', summary: `Deleted goal ${goal.text}` });
    return true;
  }
}

export function makeGoalRepository(): GoalRepository {
  return new GoalRepository(getTenantPrisma());
}
