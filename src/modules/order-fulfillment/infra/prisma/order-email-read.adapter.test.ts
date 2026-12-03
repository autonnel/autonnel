import { describe, it, expect } from "vitest";
import { PrismaOrderEmailReadAdapter } from "./order-email-read.adapter";

const dispatch = {
  id: "d1",
  idempotencyKey: "order:ord_1:order.receipt",
  templateKey: "order.receipt",
  recipient: "a@b.co",
  renderedSubject: "Order #1001",
  renderedHtml: "<p>Thanks</p>",
  renderedText: "Thanks",
  status: "SENT",
  attemptCount: 1,
  lastError: null,
  senderHost: "shop.example",
  createdAt: new Date("2026-11-30T00:00:00Z"),
};

function adapter(rows: (typeof dispatch)[]) {
  const calls: unknown[] = [];
  const db = {
    dispatch: {
      findMany: async () => rows,
      count: async () => rows.length,
      findFirst: async (args: { where: { id: string; idempotencyKey: { startsWith: string } } }) => {
        calls.push(args);
        return rows.find((r) => r.id === args.where.id && r.idempotencyKey.startsWith(args.where.idempotencyKey.startsWith)) ?? null;
      },
    },
  };
  return { adapter: new PrismaOrderEmailReadAdapter(db as never), calls };
}

describe("PrismaOrderEmailReadAdapter.body", () => {
  it("returns the rendered content of an order email", async () => {
    const { adapter: a } = adapter([dispatch]);
    const body = await a.body("d1");
    expect(body).toMatchObject({
      id: "d1",
      subject: "Order #1001",
      recipient: "a@b.co",
      senderHost: "shop.example",
      html: "<p>Thanks</p>",
      text: "Thanks",
      createdAt: "2026-11-30T00:00:00.000Z",
    });
  });

  it("does not expose dispatches outside the order namespace", async () => {
    const { adapter: a, calls } = adapter([{ ...dispatch, id: "d2", idempotencyKey: "recall:x:1" }]);
    expect(await a.body("d2")).toBeNull();
    expect(calls[0]).toEqual({ where: { id: "d2", idempotencyKey: { startsWith: "order:" } } });
  });

  it("returns null content when the email was never rendered", async () => {
    const { adapter: a } = adapter([{ ...dispatch, renderedHtml: null as never, renderedText: null as never }]);
    expect(await a.body("d1")).toMatchObject({ html: null, text: null });
  });
});
