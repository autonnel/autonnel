import { vi } from 'vitest';

// Mirrors the unique lookup on id plus the tenant filter the real client applies.
export function fakeCheckoutSessionDb() {
  const rows = new Map<string, { tenantId: string; data: unknown; expiresAt: Date }>();
  const checkoutSession = {
    findUnique: vi.fn(async ({ where }: { where: { id: string; tenantId: string } }) => {
      const row = rows.get(where.id);
      return row && row.tenantId === where.tenantId ? { data: structuredClone(row.data), expiresAt: row.expiresAt } : null;
    }),
    upsert: vi.fn(async ({ where, create, update }: any) => {
      const row = rows.get(where.id);
      if (!row) rows.set(where.id, { tenantId: create.tenantId, data: structuredClone(create.data), expiresAt: create.expiresAt });
      else if (row.tenantId !== where.tenantId) throw new Error('unique constraint failed on id');
      else rows.set(where.id, { ...row, data: structuredClone(update.data), expiresAt: update.expiresAt });
      return {};
    }),
  };
  return { rows, db: { checkoutSession } };
}
