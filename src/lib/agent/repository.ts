import { getTenantPrisma } from '@/modules/platform/infra/prisma-tenant-extension';
import { getCurrentTenantId } from '@/lib/tenant/context';
import type { QuietConversation } from './memory/extract';
import type { ActionPreview, ActionStatus, AgentActionView, AgentPageContext, StoredMessage, ToolTrace } from './types';

const TITLE_MAX = 80;
export const RUNNING_STALE_MS = 5 * 60 * 1000;
export const ACTION_UNKNOWN_MESSAGE = 'Outcome unknown. Check the result before trying again.';

// A run whose outcome was never saved (worker cancelled, database error) must not stay "running".
const isStale = (row: any, now: Date) =>
  row.status === 'running' && row.decidedAt && now.getTime() - new Date(row.decidedAt).getTime() > RUNNING_STALE_MS;

const toActionView = (row: any, status: ActionStatus = row.status): AgentActionView => ({
  id: row.id,
  tool: row.tool,
  title: row.title,
  args: row.args,
  preview: (row.preview ?? null) as ActionPreview | null,
  destructive: row.destructive,
  status,
  error: row.error ?? null,
  expiresAt: new Date(row.expiresAt).toISOString(),
  ...(row.autoApplied ? { autoApplied: true } : {}),
  ...(row.autoApplied && row.result?.status === 'suggested' ? { suggested: true } : {}),
});

const QUIET_CANDIDATES = 200;

const toDay = (day: string) => new Date(`${day}T00:00:00.000Z`);

export class AgentRepository {
  constructor(private readonly db: any) {}

  async createConversation(input: {
    userId: string;
    title: string;
    context: AgentPageContext | null;
    origin?: 'chat' | 'alert';
    alertRunId?: string;
  }): Promise<{ id: string }> {
    const row = await this.db.agentConversation.create({
      data: {
        userId: input.userId,
        title: input.title.slice(0, TITLE_MAX),
        context: input.context ?? undefined,
        ...(input.origin ? { origin: input.origin } : {}),
        ...(input.alertRunId ? { alertRunId: input.alertRunId } : {}),
      },
    });
    return { id: row.id };
  }

  async findAlertConversation(userId: string, runId: string): Promise<{ id: string } | null> {
    const row = await this.db.agentConversation.findFirst({
      where: { userId, alertRunId: runId },
      select: { id: true },
    });
    return row ? { id: row.id as string } : null;
  }

  async getConversation(userId: string, id: string) {
    const row = await this.db.agentConversation.findFirst({
      where: { id, userId },
      include: { messages: { orderBy: { createdAt: 'asc' } } },
    });
    if (!row) return null;
    return {
      id: row.id as string,
      title: row.title as string,
      context: (row.context ?? null) as AgentPageContext | null,
      origin: (row.origin === 'alert' ? 'alert' : 'chat') as 'chat' | 'alert',
      messages: row.messages.map((m: any): StoredMessage => ({
        id: m.id,
        role: m.role,
        content: m.content,
        trace: (m.trace ?? null) as ToolTrace[] | null,
        tokensIn: m.tokensIn,
        tokensOut: m.tokensOut,
        createdAt: m.createdAt,
      })),
    };
  }

  async listConversations(userId: string, limit = 50): Promise<Array<{ id: string; title: string; updatedAt: Date }>> {
    return this.db.agentConversation.findMany({
      where: { userId },
      orderBy: { updatedAt: 'desc' },
      take: limit,
      select: { id: true, title: true, updatedAt: true },
    });
  }

  async appendMessages(conversationId: string, messages: Array<Omit<StoredMessage, 'id' | 'createdAt'>>): Promise<void> {
    if (messages.length === 0) return;
    const base = Date.now();
    await this.db.agentMessage.createMany({
      data: messages.map((m, i) => ({
        conversationId,
        role: m.role,
        content: m.content,
        trace: m.trace ?? undefined,
        tokensIn: m.tokensIn,
        tokensOut: m.tokensOut,
        createdAt: new Date(base + i),
      })),
    });
    await this.db.agentConversation.update({ where: { id: conversationId }, data: { updatedAt: new Date() } });
  }

  async deleteConversation(userId: string, id: string): Promise<boolean> {
    const res = await this.db.agentConversation.deleteMany({ where: { id, userId } });
    return res.count > 0;
  }

  async createAction(input: {
    conversationId: string;
    userId: string;
    tool: string;
    title: string;
    args: unknown;
    preview: ActionPreview | null;
    destructive: boolean;
    expiresAt: Date;
  }): Promise<AgentActionView> {
    const row = await this.db.agentAction.create({
      data: {
        conversationId: input.conversationId,
        userId: input.userId,
        tool: input.tool,
        title: input.title,
        args: input.args as any,
        preview: input.preview ?? undefined,
        destructive: input.destructive,
        status: 'pending',
        expiresAt: input.expiresAt,
      },
    });
    return toActionView(row);
  }

  // The record of a change the assistant applied without a card: never pending, so never claimable.
  async recordAppliedAction(input: {
    conversationId: string;
    userId: string;
    tool: string;
    title: string;
    args: unknown;
    preview: ActionPreview | null;
    destructive: boolean;
    now: Date;
  }): Promise<AgentActionView> {
    const row = await this.db.agentAction.create({
      data: {
        conversationId: input.conversationId,
        userId: input.userId,
        tool: input.tool,
        title: input.title,
        args: input.args as any,
        preview: input.preview ?? undefined,
        destructive: input.destructive,
        status: 'running',
        autoApplied: true,
        decidedAt: input.now,
        expiresAt: input.now,
      },
    });
    return toActionView(row);
  }

  async getAction(userId: string, id: string, now: Date = new Date()): Promise<(AgentActionView & { conversationId: string }) | null> {
    const row = await this.db.agentAction.findFirst({ where: { id, userId } });
    if (!row) return null;
    let status: ActionStatus = row.status;
    if (status === 'pending' && new Date(row.expiresAt) <= now) {
      status = 'expired';
      await this.db.agentAction.updateMany({ where: { id, status: 'pending' }, data: { status: 'expired', decidedAt: now } });
    }
    if (isStale(row, now)) {
      await this.db.agentAction.updateMany({ where: { id, status: 'running' }, data: { status: 'failed', error: ACTION_UNKNOWN_MESSAGE } });
      return { ...toActionView({ ...row, error: ACTION_UNKNOWN_MESSAGE }, 'failed'), conversationId: row.conversationId as string };
    }
    return { ...toActionView(row, status), conversationId: row.conversationId as string };
  }

  async claimAction(userId: string, id: string, now: Date): Promise<boolean> {
    const res = await this.db.agentAction.updateMany({
      where: { id, userId, status: 'pending', expiresAt: { gt: now } },
      data: { status: 'running', decidedAt: now },
    });
    return res.count === 1;
  }

  async finishAction(id: string, outcome: { status: 'done' | 'failed'; result?: unknown; error?: string }): Promise<void> {
    await this.db.agentAction.update({
      where: { id },
      data: {
        status: outcome.status,
        result: outcome.result === undefined ? undefined : (outcome.result as any),
        error: outcome.error,
        decidedAt: new Date(),
      },
    });
  }

  async cancelAction(userId: string, id: string): Promise<boolean> {
    const res = await this.db.agentAction.updateMany({
      where: { id, userId, status: 'pending' },
      data: { status: 'cancelled', decidedAt: new Date() },
    });
    return res.count === 1;
  }

  async supersedePending(conversationId: string): Promise<number> {
    const res = await this.db.agentAction.updateMany({
      where: { conversationId, status: 'pending' },
      data: { status: 'cancelled', error: 'superseded', decidedAt: new Date() },
    });
    return res.count;
  }

  async listActions(conversationId: string, now: Date = new Date()): Promise<AgentActionView[]> {
    const rows = await this.db.agentAction.findMany({ where: { conversationId }, orderBy: { createdAt: 'asc' } });
    return rows.map((r: any) => {
      if (isStale(r, now)) return toActionView({ ...r, error: ACTION_UNKNOWN_MESSAGE }, 'failed');
      return toActionView(r, r.status === 'pending' && new Date(r.expiresAt) <= now ? 'expired' : r.status);
    });
  }

  async recordUsage(input: { day: string; source: string; tokensIn: number; tokensOut: number; kind?: 'turn' | 'watch' | 'memory' }): Promise<void> {
    const day = toDay(input.day);
    const counter = input.kind === 'watch' ? 'watchLlmRuns' : input.kind === 'memory' ? 'memoryRuns' : 'turns';
    await this.db.agentUsage.upsert({
      where: { tenantId_day_source: { tenantId: getCurrentTenantId(), day, source: input.source } },
      update: { [counter]: { increment: 1 }, tokensIn: { increment: input.tokensIn }, tokensOut: { increment: input.tokensOut } },
      create: { day, source: input.source, turns: 0, watchLlmRuns: 0, memoryRuns: 0, [counter]: 1, tokensIn: input.tokensIn, tokensOut: input.tokensOut },
    });
  }

  async memoryRunsOn(day: string): Promise<number> {
    const agg = await this.db.agentUsage.aggregate({ where: { day: toDay(day) }, _sum: { memoryRuns: true } });
    return agg._sum.memoryRuns ?? 0;
  }

  // Conversations quiet since `before` with something new since their last memory pass, newest first.
  async quietConversations(input: { before: Date; since: Date; limit: number }): Promise<QuietConversation[]> {
    const rows: Array<{ id: string; userId: string; origin: string; memoryPassAt: Date | null; updatedAt: Date }> =
      await this.db.agentConversation.findMany({
        where: { updatedAt: { lt: input.before, gte: input.since } },
        orderBy: { updatedAt: 'desc' },
        take: QUIET_CANDIDATES,
        select: { id: true, userId: true, origin: true, memoryPassAt: true, updatedAt: true },
      });
    const due = rows.filter((r) => r.memoryPassAt === null || new Date(r.memoryPassAt) < new Date(r.updatedAt)).slice(0, input.limit);
    if (due.length === 0) return [];
    const messages: any[] = await this.db.agentMessage.findMany({
      where: { conversationId: { in: due.map((r) => r.id) }, role: 'user' },
      orderBy: { createdAt: 'asc' },
    });
    return due.map((r) => ({
      id: r.id,
      userId: r.userId,
      origin: r.origin === 'alert' ? 'alert' : 'chat',
      memoryPassAt: r.memoryPassAt,
      updatedAt: r.updatedAt,
      messages: messages
        .filter((m) => m.conversationId === r.id)
        .map((m): StoredMessage => ({ id: m.id, role: m.role, content: m.content, trace: null, tokensIn: m.tokensIn, tokensOut: m.tokensOut, createdAt: m.createdAt })),
    }));
  }

  // Passing updatedAt keeps it: Prisma would otherwise bump it and reorder the conversation list.
  async markMemoryPass(id: string, at: Date, updatedAt: Date): Promise<void> {
    await this.db.agentConversation.update({ where: { id }, data: { memoryPassAt: at, updatedAt } });
  }

  async platformTokensOn(day: string): Promise<number> {
    const agg = await this.db.agentUsage.aggregate({
      where: { day: toDay(day), source: 'platform' },
      _sum: { tokensIn: true, tokensOut: true },
    });
    return (agg._sum.tokensIn ?? 0) + (agg._sum.tokensOut ?? 0);
  }

  async usageSummary(range: { from: string; to: string }): Promise<{ turns: number; tokensIn: number; tokensOut: number }> {
    const agg = await this.db.agentUsage.aggregate({
      where: { day: { gte: toDay(range.from), lte: toDay(range.to) } },
      _sum: { turns: true, tokensIn: true, tokensOut: true },
    });
    return {
      turns: agg._sum.turns ?? 0,
      tokensIn: agg._sum.tokensIn ?? 0,
      tokensOut: agg._sum.tokensOut ?? 0,
    };
  }
}

export function makeAgentRepository(): AgentRepository {
  return new AgentRepository(getTenantPrisma());
}
