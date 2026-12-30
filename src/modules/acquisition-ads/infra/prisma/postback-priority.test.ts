import { describe, expect, it, vi } from 'vitest';
import { PrismaPostbackRepository } from './postback.repository';

const row = (eventId: string, minute: number) => ({
  id: eventId,
  destinationId: 'd1',
  eventId,
  status: 'PENDING',
  attemptCount: 0,
  attempts: [],
  nextAttemptAt: null,
  createdAt: new Date(minute * 60_000),
  eventSnapshot: { eventName: 'any', eventId, eventTimeMs: 1, value: null, sourceUrl: null },
});

type Cond = { eventId?: { startsWith: string }; OR?: Cond[]; NOT?: Cond[]; nextAttemptAt?: unknown };
const matches = (r: { eventId: string }, c: Cond): boolean => {
  if (c.NOT) return !c.NOT.some((n) => matches(r, n));
  if (c.OR) return c.OR.some((o) => matches(r, o));
  return c.eventId ? r.eventId.startsWith(c.eventId.startsWith) : true;
};

function repoWith(rows: ReturnType<typeof row>[]) {
  const findMany = vi.fn(async (args: any) =>
    rows
      .filter((r) => (args.where.AND as Cond[]).every((c) => matches(r, c)))
      .sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime())
      .slice(0, args.take),
  );
  return { findMany, repo: new PrismaPostbackRepository({ findMany, findFirst: vi.fn(), upsert: vi.fn() }) };
}

const views = Array.from({ length: 5 }, (_, i) => row(`PageView:v${i}:p`, i));

describe('claimDuePending priority', () => {
  it('takes sales first, then payment starts, then views, oldest first', async () => {
    const { repo } = repoWith([
      ...views,
      row('CheckoutView:v:p', 9),
      row('InitiatePayment:s:1', 10),
      row('Purchase:s:1', 12),
      row('V3h1X2QUoYoj:6691', 11),
    ]);
    const due = await repo.claimDuePending(5, 0);
    expect(due.map((p) => p.eventId)).toEqual([
      'V3h1X2QUoYoj:6691', 'Purchase:s:1', 'InitiatePayment:s:1', 'PageView:v0:p', 'PageView:v1:p',
    ]);
  });

  it('stops querying once the limit is filled', async () => {
    const { repo, findMany } = repoWith([...views, row('Purchase:s:1', 12), row('Purchase:s:2', 13)]);
    expect((await repo.claimDuePending(2, 0)).map((p) => p.eventId)).toEqual(['Purchase:s:1', 'Purchase:s:2']);
    expect(findMany).toHaveBeenCalledTimes(1);
  });
});
