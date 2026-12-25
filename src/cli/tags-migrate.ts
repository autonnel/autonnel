import { makeTags } from '@/composition/make-tags';
import { getBasePrisma } from '@/lib/db';
import { runWithTenant } from '@/lib/tenant/context';

const BATCH = 500;
const SOURCES = [
  { entity: 'funnel', table: 'funnels', column: 'funnelId' },
  { entity: 'order', table: 'orders', column: 'orderId' },
] as const;

export interface TagsMigrated { values: number; funnels: number; orders: number }

const fold = (text: string) => text.trim().replace(/\s+/g, ' ').toLowerCase();

// Copies the pre-1.35 flat lists under the default key. A value already held under any key is left
// alone, so it can run again after tags were moved or the old worker wrote more.
export async function migrateTags(tenantId: string): Promise<TagsMigrated> {
  const db = getBasePrisma();
  return runWithTenant(tenantId, async () => {
    const tags = makeTags();
    const key = (await tags.keys()).find((k) => k.isDefault)!;
    const out: TagsMigrated = { values: 0, funnels: 0, orders: 0 };

    const ensureValues = async (values: readonly string[]): Promise<void> => {
      if (values.length === 0) return;
      const { count } = await db.tagValue.createMany({
        data: values.map((value) => ({ tenantId, keyId: key.id, value: value.trim().replace(/\s+/g, ' '), normalized: fold(value) })),
        skipDuplicates: true,
      });
      out.values += count;
    };

    for (const { entity, table, column } of SOURCES) {
      for (let after = ''; ;) {
        const rows = await db.$queryRawUnsafe<Array<{ id: string; tags: string[] }>>(
          `SELECT "id", "tags" FROM "${table}" WHERE "tenantId" = $1 AND "id" > $2 AND cardinality("tags") > 0 ORDER BY "id" LIMIT ${BATCH}`,
          tenantId, after,
        );
        if (rows.length === 0) break;
        after = rows[rows.length - 1].id;
        const held = await tags.attributesOf(entity, rows.map((r) => r.id));
        const missing = rows.flatMap(({ id, tags: list }) => {
          const own = new Set(Object.values(held.get(id) ?? {}).flat().map(fold));
          return list.filter((t) => fold(t) && !own.has(fold(t))).map((value) => ({ id, value }));
        });
        if (missing.length === 0) continue;
        await ensureValues(missing.map((m) => m.value));
        const stored = await db.tagValue.findMany({
          where: { tenantId, keyId: key.id, normalized: { in: [...new Set(missing.map((m) => fold(m.value)))] } },
          select: { id: true, normalized: true },
        });
        const idOf = new Map(stored.map((v) => [v.normalized, v.id]));
        const now = Date.now();
        await db.tagAssignment.createMany({
          data: missing.map(({ id, value }, i) => {
            const valueId = idOf.get(fold(value))!;
            return { tenantId, keyId: key.id, valueId, slot: key.multi ? valueId : '', [column]: id, createdAt: new Date(now + i) };
          }) as never,
          skipDuplicates: true,
        });
        out[entity === 'funnel' ? 'funnels' : 'orders'] += new Set(missing.map((m) => m.id)).size;
      }
    }

    const registered = await db.orderTag.findMany({ where: { tenantId }, select: { tag: true } });
    const known = new Set((await db.tagValue.findMany({ where: { tenantId }, select: { normalized: true } })).map((v) => v.normalized));
    await ensureValues(registered.map((t) => t.tag).filter((tag) => !known.has(fold(tag))));
    return out;
  });
}

// A 1.35 worker only writes the required flag, which meant required on funnels.
export async function syncRequiredOn(): Promise<number> {
  return getBasePrisma().$executeRawUnsafe(
    `UPDATE "tag_keys" SET "requiredOn" = CASE WHEN "required" THEN array_append(array_remove("requiredOn", 'funnel'), 'funnel') ELSE array_remove("requiredOn", 'funnel') END
     WHERE "required" <> ('funnel' = ANY("requiredOn"))`,
  );
}

export async function runTagsMigrate(): Promise<void> {
  try {
    const synced = await syncRequiredOn();
    if (synced > 0) process.stdout.write(`${synced} tag key(s): required on funnels carried over\n`);
    const tenants = await getBasePrisma().$queryRawUnsafe<Array<{ tenantId: string }>>(
      `SELECT "tenantId" FROM "funnels" WHERE cardinality("tags") > 0
       UNION SELECT "tenantId" FROM "orders" WHERE cardinality("tags") > 0
       UNION SELECT "tenantId" FROM "order_tags"`,
    );
    if (tenants.length === 0) process.stdout.write('No tags to migrate.\n');
    for (const { tenantId } of tenants) {
      const { values, funnels, orders } = await migrateTags(tenantId);
      process.stdout.write(`tenant ${tenantId}: ${values} new value(s), ${funnels} funnel(s) and ${orders} order(s) updated\n`);
    }
  } catch (err) {
    process.stderr.write(`Error: ${(err as Error).message}\n`);
    process.exit(1);
  }
}
