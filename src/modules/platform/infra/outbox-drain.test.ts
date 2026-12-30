import { describe, it, expect, vi } from "vitest";
import { OutboxDrainService, RECORD_ONLY_EVENTS, outboxBackoffMs } from "./outbox-event-publisher";
import { catalogEventIdsForEnvelope } from "@/lib/notifications/event-source-map";
import type { DomainEventEnvelope } from "../../shared-kernel";

interface Row {
  eventId: string;
  type: string;
  tenantId: string;
  occurredAt: Date;
  payload: unknown;
  correlation: unknown;
  attemptCount: number;
  publishedAt: Date | null;
  failedAt: Date | null;
  nextRetryAt: Date | null;
  lastError: string | null;
  deadLetteredAt: Date | null;
  createdAt: Date;
  claimedAt: Date | null;
}

function makeRow(eventId: string, createdAt: Date): Row {
  return {
    eventId, type: "payment.captured", tenantId: "t1", occurredAt: createdAt,
    payload: { saleRef: "s1" }, correlation: { saleRef: "s1" }, attemptCount: 0,
    publishedAt: null, failedAt: null, nextRetryAt: null, lastError: null, deadLetteredAt: null, createdAt,
    claimedAt: null,
  };
}

// In-memory stand-in mirroring the exact query/update shapes OutboxDrainService issues.
function makeFakeDb(rows: Row[], clock: () => Date) {
  return {
    jobOutbox: {
      findMany: vi.fn(async ({ where, take }: { where: { type: { notIn: string[] } }; take: number }) => {
        const now = clock();
        const leaseCutoff = new Date(now.getTime() - 120_000);
        return rows
          .filter((r) => !where.type.notIn.includes(r.type))
          .filter((r) => r.publishedAt === null && r.deadLetteredAt === null && (r.nextRetryAt === null || r.nextRetryAt <= now))
          .filter((r) => r.claimedAt === null || r.claimedAt < leaseCutoff)
          .sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime())
          .slice(0, take)
          .map((r) => ({ ...r }));
      }),
      // Mirrors the conditional claim: only the first caller for a row wins.
      updateMany: vi.fn(async ({ where, data }: { where: { eventId?: string; type?: { in: string[] } }; data: Partial<Row> }) => {
        const now = clock();
        const { type } = where;
        if (type) {
          const open = rows.filter((x) => x.publishedAt === null && type.in.includes(x.type));
          open.forEach((x) => Object.assign(x, data));
          return { count: open.length };
        }
        const leaseCutoff = new Date(now.getTime() - 120_000);
        const r = rows.find((x) => x.eventId === where.eventId);
        if (!r) return { count: 0 };
        if (r.publishedAt !== null) return { count: 0 };
        if (r.claimedAt !== null && r.claimedAt >= leaseCutoff) return { count: 0 };
        Object.assign(r, data);
        return { count: 1 };
      }),
      update: vi.fn(async ({ where, data }: { where: { eventId: string }; data: Partial<Row> }) => {
        const r = rows.find((x) => x.eventId === where.eventId)!;
        Object.assign(r, data);
        return { ...r };
      }),
    },
  };
}

describe("outboxBackoffMs", () => {
  it("retries the first failure immediately then backs off, capped", () => {
    expect(outboxBackoffMs(1)).toBe(0);
    expect(outboxBackoffMs(2)).toBe(30_000);
    expect(outboxBackoffMs(3)).toBe(60_000);
    expect(outboxBackoffMs(4)).toBe(120_000);
    expect(outboxBackoffMs(20)).toBe(60 * 60_000);
  });
});

describe("OutboxDrainService at-least-once", () => {
  it("publishes on success and clears retry bookkeeping", async () => {
    const rows = [makeRow("e1", new Date(0))];
    const now = new Date("2026-01-01T00:00:00Z");
    const db = makeFakeDb(rows, () => now);
    const deliver = vi.fn(async () => {});
    const svc = new OutboxDrainService(db, deliver, 100, () => now);

    const delivered = await svc.drain();

    expect(delivered).toBe(1);
    expect(deliver).toHaveBeenCalledTimes(1);
    expect(rows[0].publishedAt).toEqual(now);
    expect(rows[0].nextRetryAt).toBeNull();
  });

  it("does NOT mark published when the handler fails; schedules a retry", async () => {
    const rows = [makeRow("e1", new Date(0))];
    const now = new Date("2026-01-01T00:00:00Z");
    const db = makeFakeDb(rows, () => now);
    const deliver = vi.fn(async () => {
      throw new Error("transient downstream failure");
    });
    const svc = new OutboxDrainService(db, deliver, 100, () => now);

    const delivered = await svc.drain();

    expect(delivered).toBe(0);
    expect(rows[0].publishedAt).toBeNull();
    expect(rows[0].attemptCount).toBe(1);
    expect(rows[0].failedAt).toEqual(now);
    expect(rows[0].lastError).toContain("transient downstream failure");
    // attempt 1 => immediate retry eligibility
    expect(rows[0].nextRetryAt).toEqual(now);
    expect(rows[0].deadLetteredAt).toBeNull();
  });

  it("redelivers a transiently-failed event until it succeeds (at-least-once)", async () => {
    const rows = [makeRow("e1", new Date(0))];
    let t = new Date("2026-01-01T00:00:00Z").getTime();
    const clock = () => new Date(t);
    const db = makeFakeDb(rows, clock);
    const deliver = vi
      .fn<(e: DomainEventEnvelope) => Promise<void>>()
      .mockRejectedValueOnce(new Error("blip"))
      .mockResolvedValueOnce(undefined);
    const svc = new OutboxDrainService(db, deliver, 100, clock);

    expect(await svc.drain()).toBe(0); // first tick fails
    expect(rows[0].publishedAt).toBeNull();

    t += 1; // next tick, nextRetryAt (== prev now) is now due
    expect(await svc.drain()).toBe(1); // redelivered and published
    expect(deliver).toHaveBeenCalledTimes(2);
    expect(rows[0].publishedAt).not.toBeNull();
    expect(rows[0].lastError).toBeNull();
  });

  it("honors backoff: a row is skipped until nextRetryAt is due", async () => {
    const rows = [makeRow("e1", new Date(0))];
    rows[0].attemptCount = 1; // force a >0 backoff on the next failure
    let t = new Date("2026-01-01T00:00:00Z").getTime();
    const clock = () => new Date(t);
    const db = makeFakeDb(rows, clock);
    const deliver = vi.fn(async () => {
      throw new Error("still failing");
    });
    const svc = new OutboxDrainService(db, deliver, 100, clock);

    await svc.drain(); // attemptCount -> 2, nextRetryAt = now + 30s
    expect(rows[0].nextRetryAt!.getTime()).toBe(t + 30_000);

    deliver.mockClear();
    t += 10_000; // 10s later: not yet due
    await svc.drain();
    expect(deliver).not.toHaveBeenCalled();

    t += 25_000; // now past the 30s backoff
    await svc.drain();
    expect(deliver).toHaveBeenCalledTimes(1);
  });

  it("dead-letters after the attempt ceiling and stops redelivering", async () => {
    const rows = [makeRow("e1", new Date(0))];
    let t = new Date("2026-01-01T00:00:00Z").getTime();
    const clock = () => new Date(t);
    const db = makeFakeDb(rows, clock);
    const deliver = vi.fn(async () => {
      throw new Error("permanent");
    });
    const svc = new OutboxDrainService(db, deliver, 100, clock, 3); // maxAttempts = 3

    for (let i = 0; i < 5; i++) {
      await svc.drain();
      t += 60 * 60_000; // jump past any backoff each tick
    }

    expect(rows[0].deadLetteredAt).not.toBeNull();
    expect(rows[0].publishedAt).toBeNull();
    expect(rows[0].nextRetryAt).toBeNull();
    expect(rows[0].attemptCount).toBe(3);
    expect(deliver).toHaveBeenCalledTimes(3); // not retried once dead-lettered
  });
});

describe("OutboxDrainService — atomic claim prevents double delivery", () => {
  it("delivers a row exactly once across two overlapping drains", async () => {
    const rows = [makeRow("e1", new Date("2026-01-01T00:00:00Z"))];
    const clock = () => new Date("2026-01-01T00:00:10Z");
    const db = makeFakeDb(rows, clock);
    const delivered: string[] = [];
    const deliver = async (e: DomainEventEnvelope) => {
      delivered.push(e.eventId);
    };

    const a = new OutboxDrainService(db, deliver, 100, clock);
    const b = new OutboxDrainService(db, deliver, 100, clock);
    await Promise.all([a.drain(), b.drain()]);

    expect(delivered).toEqual(["e1"]);
    expect(rows[0].publishedAt).not.toBeNull();
  });

  it("a second drain after a completed one delivers nothing", async () => {
    const rows = [makeRow("e2", new Date("2026-01-01T00:00:00Z"))];
    const clock = () => new Date("2026-01-01T00:00:10Z");
    const db = makeFakeDb(rows, clock);
    const delivered: string[] = [];
    const deliver = async (e: DomainEventEnvelope) => {
      delivered.push(e.eventId);
    };

    await new OutboxDrainService(db, deliver, 100, clock).drain();
    delivered.length = 0;
    const count = await new OutboxDrainService(db, deliver, 100, clock).drain();

    expect(delivered).toEqual([]);
    expect(count).toBe(0);
  });

  it("releases the claim on failure so the retry can pick it up", async () => {
    const rows = [makeRow("e3", new Date("2026-01-01T00:00:00Z"))];
    const clock = () => new Date("2026-01-01T00:00:10Z");
    const db = makeFakeDb(rows, clock);
    const deliver = async () => {
      throw new Error("transient");
    };

    await new OutboxDrainService(db, deliver, 100, clock).drain();

    expect(rows[0].claimedAt).toBeNull();
    expect(rows[0].publishedAt).toBeNull();
    expect(rows[0].attemptCount).toBe(1);
  });
});

describe("OutboxDrainService — checkout pass", () => {
  it("delivers the waiting sale's events first and stops once the caller has what it needs", async () => {
    const now = new Date("2026-11-20T15:26:41Z");
    const backlog = [1, 2, 3].map((n) => ({ ...makeRow(`old-${n}`, new Date(now.getTime() - 60_000 + n)), payload: { saleRef: "other" }, correlation: { saleRef: "other" } }));
    const mine = { ...makeRow("mine", now), payload: { saleRef: "s-mine" }, correlation: { saleRef: "s-mine" } };
    const rows = [...backlog, mine];
    const db = makeFakeDb(rows, () => now);
    const seen: string[] = [];
    const deliver = vi.fn(async (e: DomainEventEnvelope) => { seen.push(e.eventId); });
    const svc = new OutboxDrainService(db, deliver, 100, () => now);

    const delivered = await svc.drain({
      prioritize: (r) => JSON.stringify(r.payload).includes("s-mine"),
      stopWhen: async () => seen.includes("mine"),
    });
    expect(seen).toEqual(["mine"]);
    expect(delivered).toBe(1);
    expect(rows.filter((r) => r.publishedAt === null).map((r) => r.eventId)).toEqual(["old-1", "old-2", "old-3"]);

    await svc.drain();
    expect(seen).toEqual(["mine", "old-1", "old-2", "old-3"]);
  });
});

describe("OutboxDrainService - record-only events", () => {
  const now = new Date("2026-12-26T01:55:00Z");
  const backlog = () =>
    Array.from({ length: 250 }, (_, n) => ({
      ...makeRow(`rec-${n}`, new Date(now.getTime() - 86_400_000 + n)),
      type: RECORD_ONLY_EVENTS[n % RECORD_ONLY_EVENTS.length],
    }));

  it("delivers a payment in the first pass however many record-only events are ahead of it", async () => {
    const rows = [...backlog(), makeRow("paid", now)];
    const seen: string[] = [];
    const svc = new OutboxDrainService(makeFakeDb(rows, () => now), async (e) => { seen.push(e.eventId); }, 100, () => now);

    expect(await svc.drain()).toBe(1);
    expect(seen).toEqual(["paid"]);
    expect(rows.every((r) => r.publishedAt !== null)).toBe(true);
  });

  it("leaves them to the scheduled drain when a buyer is waiting", async () => {
    const rows = [...backlog(), makeRow("paid", now)];
    const svc = new OutboxDrainService(makeFakeDb(rows, () => now), async () => {}, 100, () => now);

    await svc.drain({ stopWhen: async () => true });
    expect(rows.filter((r) => r.publishedAt !== null).map((r) => r.eventId)).toEqual(["paid"]);
  });

  it("lists only events no notification can subscribe to", () => {
    expect(RECORD_ONLY_EVENTS.flatMap((type) => catalogEventIdsForEnvelope(type))).toEqual([]);
  });
});
