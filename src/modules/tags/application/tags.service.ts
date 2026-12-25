import { auditOnlyRead, diffFields, recordAudit } from '@/lib/audit/record';
import { MAX_TAGS_PER_FUNNEL, normalizeTags, TagValidationError } from '@/lib/funnels/tags';
import { TAG_ENTITY_INFO, type Attributes, type CoreTagEntity, type TagEntity, type TagKeyInfo, type TagOptionGroup, type TagTypeInfo } from '@/lib/tags/filter';
import type { getTenantPrisma } from '@/modules/platform/infra/prisma-tenant-extension';
import { getCurrentTenantId } from '@/lib/tenant/context';

type Client = ReturnType<typeof getTenantPrisma>;

export const DEFAULT_TAG_KEY = 'name';
const CORE_TYPES: readonly CoreTagEntity[] = ['funnel', 'order', 'ad_account'];
const MAX_KEY_LENGTH = 32;
const ID_CHUNK = 5000;

// mirror: the pre-1.35 table with a tags column. Constants, never input.
const ENTITY = {
  funnel: { column: 'funnelId', mirror: 'funnels', subject: 'A funnel', plural: 'funnels' },
  order: { column: 'orderId', mirror: 'orders', subject: 'An order', plural: 'orders' },
  ad_account: { column: 'adConnectionId', mirror: null, subject: 'An ad account', plural: 'ad accounts' },
} as const;

interface ObjectColumns {
  funnelId: string | null;
  orderId: string | null;
  adConnectionId: string | null;
  externalType: string | null;
  externalId: string | null;
}

const OBJECT_COLUMNS = { funnelId: true, orderId: true, adConnectionId: true, externalType: true, externalId: true } as const;

export interface TagPluginType extends TagTypeInfo {
  labels(ids: string[]): Promise<Map<string, string>>;
}

export interface TaggedObject {
  entity: TagEntity;
  id: string;
}

const isCore = (entity: TagEntity): entity is CoreTagEntity => Object.hasOwn(ENTITY, entity);
// Typed as the external pair; core types use their own column instead.
const columnsOf = <T>(entity: TagEntity, id: T) =>
  (isCore(entity) ? { [ENTITY[entity].column]: id } : { externalType: entity, externalId: id }) as { externalType?: string; externalId?: T };
const whereObjects = (entity: TagEntity, ids: readonly string[]) => columnsOf(entity, { in: [...ids] });
const keyOf = ({ entity, id }: TaggedObject) => `${entity}|${id}`;

export interface TagKeyInput {
  name: string;
  multi: boolean;
  requiredOn: TagEntity[];
  appliesTo: TagEntity[];
  restricted?: boolean;
}

export interface TagValueOverview {
  id: string;
  value: string;
  counts: Record<TagEntity, number>;
}

export type TagKeyOverview = TagKeyInfo & { values: TagValueOverview[] };

export interface MoveConflict {
  entity: TagEntity;
  id: string;
  label: string;
  value: string;
}

interface AssignmentRow extends ObjectColumns {
  id: string;
  keyId: string;
  valueId: string;
  value: { value: string };
}

const fold = (text: string) => text.trim().replace(/\s+/g, ' ').toLowerCase();
const clean = (text: string) => text.trim().replace(/\s+/g, ' ');
const slotOf = (key: { multi: boolean }, valueId: string) => (key.multi ? valueId : '');
const joined = (attributes: Attributes) => Object.fromEntries(Object.entries(attributes).map(([key, values]) => [key, values.join(', ')]));
const isDuplicate = (err: unknown) => (err as { code?: string } | null)?.code === 'P2002';

function chunks<T>(items: readonly T[], size = ID_CHUNK): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < items.length; i += size) out.push(items.slice(i, i + size));
  return out;
}

function objectOf(row: ObjectColumns): TaggedObject {
  if (row.externalType) return { entity: row.externalType as TagEntity, id: row.externalId! };
  const entity = CORE_TYPES.find((e) => row[ENTITY[e].column])!;
  return { entity, id: row[ENTITY[entity].column]! };
}

// stored: the types the key has now. Those of a plugin that is not registered stay on it.
function checkKeyInput(input: TagKeyInput, types: readonly TagTypeInfo[], stored: readonly TagEntity[] = []): TagKeyInput {
  const name = clean(String(input.name ?? ''));
  if (!name) throw new TagValidationError('Key name is required');
  if (name.length > MAX_KEY_LENGTH) throw new TagValidationError(`Key names can have at most ${MAX_KEY_LENGTH} characters`);
  if (name in {}) throw new TagValidationError(`"${name}" cannot be used as a key name`);
  if (/[,:]/.test(name)) throw new TagValidationError('Key names cannot contain a comma or colon');
  const known = types.map((t) => t.id);
  const appliesTo = [...known.filter((e) => input.appliesTo.includes(e)), ...stored.filter((e) => !known.includes(e))];
  if (appliesTo.length === 0) throw new TagValidationError('A key must apply to at least one type');
  const required = types.filter((t) => (input.requiredOn ?? []).includes(t.id));
  const requiredOn = required.map((t) => t.id);
  for (const { id: entity, label, requirable } of required) {
    if (!appliesTo.includes(entity)) throw new TagValidationError(`"${name}" can only be required on types it is used on`);
    if (!requirable) throw new TagValidationError(`${label} cannot be required: they are created automatically`);
  }
  return { name, multi: !!input.multi, requiredOn, appliesTo, restricted: !!input.restricted };
}

const stored = (input: TagKeyInput) => ({ ...input, required: input.requiredOn.includes('funnel') });

export class TagsService {
  constructor(private readonly db: Client, private readonly pluginTypes: readonly TagPluginType[] = []) {}

  types(): TagTypeInfo[] {
    return [
      ...CORE_TYPES.map((id) => ({ id, ...TAG_ENTITY_INFO[id] })),
      ...this.pluginTypes.map(({ id, label, plural, requirable }) => ({ id, label, plural, requirable })),
    ];
  }

  private subject(entity: TagEntity): string {
    return isCore(entity) ? ENTITY[entity].subject : 'An object';
  }

  private pluralOf(entity: TagEntity): string {
    return this.types().find((t) => t.id === entity)?.plural ?? 'objects';
  }

  async keys(entity?: TagEntity): Promise<TagKeyInfo[]> {
    const read = () => this.db.tagKey.findMany({ orderBy: [{ position: 'asc' }, { createdAt: 'asc' }, { id: 'asc' }] });
    let rows = await read();
    if (rows.length === 0) {
      await this.db.tagKey.createMany({
        data: [{ name: DEFAULT_TAG_KEY, normalized: DEFAULT_TAG_KEY, multi: true, isDefault: true, appliesTo: [...CORE_TYPES] }] as never,
        skipDuplicates: true,
      });
      rows = await read();
    }
    const keys = rows.map(({ id, name, multi, requiredOn, isDefault, appliesTo, restricted }) => ({
      id, name, multi, requiredOn: requiredOn as TagEntity[], isDefault, appliesTo: appliesTo as TagEntity[], restricted,
    }));
    return entity ? keys.filter((k) => k.appliesTo.includes(entity)) : keys;
  }

  async defaultKey(): Promise<string> {
    return (await this.keys()).find((k) => k.isDefault)!.name;
  }

  async attributesOf(entity: TagEntity, ids: readonly string[], keys?: readonly TagKeyInfo[]): Promise<Map<string, Attributes>> {
    const out = new Map<string, Attributes>(ids.map((id) => [id, {}]));
    if (ids.length === 0) return out;
    const names = new Map((keys ?? (await this.keys())).map((k) => [k.id, k.name]));
    const rows: AssignmentRow[] = [];
    for (const part of chunks([...out.keys()])) {
      rows.push(...((await this.db.tagAssignment.findMany({
        where: whereObjects(entity, part),
        orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
        include: { value: { select: { value: true } } },
      })) as AssignmentRow[]));
    }
    const held = new Map<string, Map<string, string[]>>();
    for (const row of rows) {
      const { id } = objectOf(row);
      const byKey = held.get(id) ?? new Map<string, string[]>();
      byKey.set(row.keyId, [...(byKey.get(row.keyId) ?? []), row.value.value]);
      held.set(id, byKey);
    }
    for (const [id, byKey] of held) {
      const attributes = out.get(id)!;
      for (const [keyId, name] of names) {
        const values = byKey.get(keyId);
        if (values) attributes[name] = values;
      }
    }
    return out;
  }

  private resolve(entity: TagEntity, keys: readonly TagKeyInfo[], patch: Attributes): Map<TagKeyInfo, string[]> {
    const byName = new Map(keys.map((k) => [fold(k.name), k]));
    const out = new Map<TagKeyInfo, string[]>();
    for (const [name, raw] of Object.entries(patch)) {
      const key = byName.get(fold(name));
      if (!key) throw new TagValidationError(`Unknown tag key "${name}"`);
      const values = normalizeTags(raw, { max: MAX_TAGS_PER_FUNNEL, subject: this.subject(entity) });
      if (!key.multi && values.length > 1) throw new TagValidationError(`"${key.name}" takes one value`);
      out.set(key, values);
    }
    return out;
  }

  // Restricted keys take only values an admin already listed.
  private async assertListed(resolved: ReadonlyMap<TagKeyInfo, readonly string[]>): Promise<void> {
    const closed = [...resolved].filter(([key, values]) => key.restricted && values.length > 0);
    if (closed.length === 0) return;
    const listed = await this.db.tagValue.findMany({
      where: { OR: closed.map(([key, values]) => ({ keyId: key.id, normalized: { in: values.map(fold) } })) },
      select: { keyId: true, normalized: true },
    });
    const known = new Set(listed.map((v) => `${v.keyId}|${v.normalized}`));
    for (const [key, values] of closed) {
      const unknown = values.find((v) => !known.has(`${key.id}|${fold(v)}`));
      if (unknown !== undefined) throw new TagValidationError(`"${unknown}" is not one of the listed values of "${key.name}"`);
    }
  }

  private assertComplete(entity: TagEntity, keys: readonly TagKeyInfo[], next: Attributes): void {
    const missing = keys.find((k) => k.requiredOn.includes(entity) && !next[k.name]?.length);
    if (missing) throw new TagValidationError(`"${missing.name}" is required`);
    if (Object.values(next).flat().length > MAX_TAGS_PER_FUNNEL) {
      throw new TagValidationError(`${this.subject(entity)} can have at most ${MAX_TAGS_PER_FUNNEL} tags`);
    }
  }

  async checkRequired(entity: TagEntity, next: Attributes): Promise<void> {
    const keys = await this.keys(entity);
    const resolved = this.resolve(entity, keys, next);
    await this.assertListed(resolved);
    this.assertComplete(entity, keys, Object.fromEntries([...resolved].map(([k, v]) => [k.name, v])));
  }

  // The values an object would hold after `set`, with stored spellings.
  async plan(entity: TagEntity, id: string, patch: Attributes): Promise<{ before: Attributes; after: Attributes; changed: boolean }> {
    return this.planWith(await this.keys(), entity, id, patch);
  }

  private async planWith(all: readonly TagKeyInfo[], entity: TagEntity, id: string, patch: Attributes) {
    const keys = all.filter((k) => k.appliesTo.includes(entity));
    const resolved = this.resolve(entity, keys, patch);
    await this.assertListed(resolved);
    const before = (await this.attributesOf(entity, [id], all)).get(id)!;
    const known = resolved.size === 0 ? [] : await this.db.tagValue.findMany({
      where: { OR: [...resolved].map(([k, values]) => ({ keyId: k.id, normalized: { in: values.map(fold) } })) },
    });
    const spelling = new Map(known.map((v) => [`${v.keyId}|${v.normalized}`, v.value]));
    const after: Attributes = {};
    for (const key of all) {
      const sent = resolved.get(keys.find((k) => k.id === key.id) as TagKeyInfo);
      const values = sent ? sent.map((v) => spelling.get(`${key.id}|${fold(v)}`) ?? v) : before[key.name] ?? [];
      if (values.length > 0) after[key.name] = values;
    }
    const signature = (a: Attributes) => JSON.stringify(Object.entries(a).map(([k, v]) => [k, v.map(fold).sort()]));
    const changed = signature(before) !== signature(after);
    if (changed) this.assertComplete(entity, keys, after);
    return { before, after, changed, resolved };
  }

  // label: the object's name for the audit log, when the caller has it.
  async set(entity: TagEntity, id: string, patch: Attributes, label?: string): Promise<Attributes> {
    const keys = await this.keys();
    const { before, changed, resolved } = await this.planWith(keys, entity, id, patch);
    if (!changed) return before;

    const wanted = [...resolved].flatMap(([key, values]) => values.map((value) => ({ key, value })));
    if (wanted.length > 0) {
      await this.db.tagValue.createMany({
        data: wanted.map(({ key, value }) => ({ keyId: key.id, value, normalized: fold(value) })) as never,
        skipDuplicates: true,
      });
    }
    const stored = wanted.length === 0 ? [] : await this.db.tagValue.findMany({
      where: { OR: wanted.map(({ key, value }) => ({ keyId: key.id, normalized: fold(value) })) },
    });
    const idOf = new Map(stored.map((v) => [`${v.keyId}|${v.normalized}`, v.id]));
    const rows = wanted.flatMap(({ key, value }) => {
      const valueId = idOf.get(`${key.id}|${fold(value)}`);
      return valueId ? [{ keyId: key.id, valueId, slot: slotOf(key, valueId), ...columnsOf(entity, id) }] : [];
    });
    await this.db.$transaction([
      this.db.tagAssignment.deleteMany({
        where: { ...columnsOf(entity, id), keyId: { in: [...resolved.keys()].map((k) => k.id) } },
      }),
      ...(rows.length > 0 ? [this.db.tagAssignment.createMany({ data: rows as never, skipDuplicates: true })] : []),
    ]);
    await this.mirror(entity, [id]);
    const after = (await this.attributesOf(entity, [id], keys)).get(id)!;
    await this.auditObject(entity, id, before, after, label);
    return after;
  }

  // Funnel tags are audited with the rest of the funnel by ManageFunnelsService.
  private async auditObject(entity: TagEntity, id: string, before: Attributes, after: Attributes, known?: string): Promise<void> {
    if (entity === 'funnel') return;
    const label = known ?? (await auditOnlyRead(() => this.labels([{ entity, id }]), new Map<string, string>())).get(keyOf({ entity, id })) ?? id;
    const noun = entity === 'order' ? 'order' : entity === 'ad_account' ? 'ad account' : this.pluralOf(entity);
    recordAudit({
      action: !isCore(entity) ? 'plugin_object.tags_changed' : entity === 'order' ? 'order.tags_changed' : 'ad_account.tags_changed',
      entityType: entity, entityId: id, entityLabel: label,
      summary: `Changed tags of ${noun} "${label}"`,
      changes: diffFields(joined(before), joined(after)),
    });
  }

  // Adds and removes values of one key on many orders at once. The caller checks the limits.
  async changeOrders(ids: readonly string[], keyName: string, patch: { add: readonly string[]; remove: readonly string[] }): Promise<void> {
    const key = (await this.keys('order')).find((k) => k.name === keyName);
    if (!key) throw new TagValidationError(`Unknown tag key "${keyName}"`);
    if (ids.length === 0) return;
    const add = patch.add.map(clean);
    await this.assertListed(new Map([[key, add]]));
    const before = await this.attributesOf('order', ids);
    if (add.length > 0) {
      await this.db.tagValue.createMany({
        data: add.map((value) => ({ keyId: key.id, value, normalized: fold(value) })) as never,
        skipDuplicates: true,
      });
    }
    const values = await this.db.tagValue.findMany({ where: { keyId: key.id, normalized: { in: [...add, ...patch.remove].map(fold) } } });
    const idsOf = (wanted: readonly string[]) => wanted.flatMap((w) => values.filter((v) => v.normalized === fold(w)).map((v) => v.id));
    const rows = ids.flatMap((orderId) => idsOf(add).map((valueId) => ({ keyId: key.id, valueId, slot: slotOf(key, valueId), orderId })));
    await this.db.$transaction([
      this.db.tagAssignment.deleteMany({ where: { orderId: { in: [...ids] }, valueId: { in: idsOf(patch.remove) } } }),
      this.db.tagAssignment.createMany({ data: rows as never, skipDuplicates: true }),
    ]);
    await this.mirror('order', ids);
    const after = await this.attributesOf('order', ids);
    const names = await this.labels(ids.map((id) => ({ entity: 'order', id })));
    const labelOf = (id: string) => names.get(keyOf({ entity: 'order', id })) ?? id;
    const changes = ids.flatMap((id) =>
      diffFields({ [labelOf(id)]: before.get(id)![key.name]?.join(', ') }, { [labelOf(id)]: after.get(id)![key.name]?.join(', ') }));
    if (changes.length === 0) return;
    recordAudit({
      action: 'order.tags_changed', entityType: 'order', entityId: ids.length === 1 ? ids[0] : null,
      summary: `Changed "${key.name}" tags on ${changes.length} orders`,
      changes,
    });
  }

  async copy(entity: TagEntity, fromId: string, toId: string): Promise<void> {
    const rows = await this.db.tagAssignment.findMany({ where: columnsOf(entity, fromId), orderBy: [{ createdAt: 'asc' }, { id: 'asc' }] });
    if (rows.length === 0) return;
    await this.db.tagAssignment.createMany({
      data: rows.map(({ keyId, valueId, slot, createdAt }) => ({ keyId, valueId, slot, createdAt, ...columnsOf(entity, toId) })) as never,
      skipDuplicates: true,
    });
    await this.mirror(entity, [toId]);
  }

  // Keeps the pre-1.35 columns readable by the previous worker. Raw SQL, so orders.updatedAt stays put.
  async mirror(entity: TagEntity, ids: readonly string[]): Promise<void> {
    if (!isCore(entity)) return;
    const { mirror, column } = ENTITY[entity];
    if (!mirror) return;
    for (const part of chunks([...new Set(ids)])) {
      await this.db.$executeRawUnsafe(
        `UPDATE "${mirror}" o SET "tags" = COALESCE((
           SELECT array_agg(v."value" ORDER BY k."position", k."createdAt", k."id", a."createdAt", a."id")
           FROM "tag_assignments" a
           JOIN "tag_values" v ON v."id" = a."valueId"
           JOIN "tag_keys" k ON k."id" = a."keyId"
           WHERE a."${column}" = o."id"), '{}')
         WHERE o."tenantId" = $1 AND o."id" = ANY($2::text[])`,
        getCurrentTenantId(),
        part,
      );
    }
  }

  private async mirrorRows(rows: readonly ObjectColumns[]): Promise<void> {
    for (const entity of CORE_TYPES) {
      const ids = rows.map((r) => r[ENTITY[entity].column]).filter((id): id is string => !!id);
      if (ids.length > 0) await this.mirror(entity, ids);
    }
  }

  private async countValues(): Promise<Map<string, Record<TagEntity, number>>> {
    const [core, external] = await Promise.all([
      this.db.tagAssignment.groupBy({ by: ['valueId'], _count: { funnelId: true, orderId: true, adConnectionId: true } }),
      this.db.tagAssignment.groupBy({ by: ['valueId', 'externalType'], where: { externalType: { not: null } }, _count: { externalId: true } }),
    ]);
    const counts = new Map(core.map((r) => [r.valueId, this.noCounts({ funnel: r._count.funnelId, order: r._count.orderId, ad_account: r._count.adConnectionId })]));
    for (const r of external) counts.set(r.valueId, { ...(counts.get(r.valueId) ?? this.noCounts()), [r.externalType as TagEntity]: r._count.externalId });
    return counts;
  }

  private noCounts(over: Partial<Record<TagEntity, number>> = {}): Record<TagEntity, number> {
    return { ...Object.fromEntries(this.types().map((t) => [t.id, 0])), ...over } as Record<TagEntity, number>;
  }

  async overview(): Promise<TagKeyOverview[]> {
    const [keys, values, counts] = await Promise.all([this.keys(), this.db.tagValue.findMany(), this.countValues()]);
    return keys.map((key) => ({
      ...key,
      values: values
        .filter((v) => v.keyId === key.id)
        .map((v) => ({ id: v.id, value: v.value, counts: counts.get(v.id) ?? this.noCounts() }))
        .sort((a, b) => a.value.localeCompare(b.value, undefined, { sensitivity: 'base' })),
    }));
  }

  // Values in use on this type, plus values nothing uses yet.
  async optionGroups(entity: TagEntity): Promise<TagOptionGroup[]> {
    return (await this.overview())
      .filter((key) => key.appliesTo.includes(entity))
      .map((key) => ({
        key: key.name,
        single: !key.multi,
        restricted: !!key.restricted,
        options: key.values
          .filter((v) => key.restricted || v.counts[entity] > 0 || Object.values(v.counts).every((n) => n === 0))
          .map((v) => ({ value: v.value })),
      }));
  }

  private async key(id: string): Promise<TagKeyInfo> {
    const key = (await this.keys()).find((k) => k.id === id);
    if (!key) throw new TagValidationError('Tag key not found');
    return key;
  }

  // By keyOf(object). Objects that are gone, or whose plugin is, have no entry.
  private async labels(objects: readonly TaggedObject[]): Promise<Map<string, string>> {
    const ids = (entity: TagEntity) => [...new Set(objects.filter((o) => o.entity === entity).map((o) => o.id))];
    const plugins = this.pluginTypes.filter((t) => ids(t.id).length > 0);
    const [funnels, orders, accounts, external] = await Promise.all([
      this.db.funnel.findMany({ where: { id: { in: ids('funnel') } }, select: { id: true, name: true } }),
      this.db.order.findMany({ where: { id: { in: ids('order') } }, select: { id: true, orderNumber: true } }),
      this.db.adAccountConnection.findMany({ where: { id: { in: ids('ad_account') } }, select: { id: true, displayName: true, externalAccountId: true } }),
      Promise.all(plugins.map(async (t) => [t.id, await t.labels(ids(t.id))] as const)),
    ]);
    return new Map([
      ...funnels.map((f) => [keyOf({ entity: 'funnel', id: f.id }), f.name] as const),
      ...orders.map((o) => [keyOf({ entity: 'order', id: o.id }), o.orderNumber] as const),
      ...accounts.map((a) => [keyOf({ entity: 'ad_account', id: a.id }), a.displayName || a.externalAccountId] as const),
      ...external.flatMap(([entity, names]) => [...names].map(([id, label]) => [keyOf({ entity, id }), label] as const)),
    ]);
  }

  async createKey(input: TagKeyInput): Promise<TagKeyInfo> {
    const data = checkKeyInput(input, this.types());
    const position = (await this.keys()).length;
    try {
      const row = await this.db.tagKey.create({ data: { ...stored(data), normalized: fold(data.name), position } as never });
      recordAudit({
        action: 'tag_key.created', entityType: 'tag_key', entityId: row.id, entityLabel: data.name,
        summary: `Created tag key "${data.name}"`,
        changes: diffFields({}, { ...data, appliesTo: data.appliesTo.join(', '), requiredOn: data.requiredOn.join(', ') }),
      });
      return { id: row.id, ...data, isDefault: false };
    } catch (err) {
      if (isDuplicate(err)) throw new TagValidationError(`Tag key "${data.name}" already exists`);
      throw err;
    }
  }

  async updateKey(id: string, patch: Partial<TagKeyInput>): Promise<TagKeyInfo> {
    const current = await this.key(id);
    const appliesTo = patch.appliesTo ?? current.appliesTo;
    const next = checkKeyInput({
      name: patch.name ?? current.name,
      multi: patch.multi ?? current.multi,
      restricted: patch.restricted ?? current.restricted,
      requiredOn: patch.requiredOn ?? current.requiredOn.filter((e) => appliesTo.includes(e)),
      appliesTo,
    }, this.types(), current.appliesTo);
    const dropped = current.appliesTo.filter((e) => !next.appliesTo.includes(e));
    if (current.isDefault && dropped.some(isCore)) throw new TagValidationError('The default key applies to every type');
    for (const entity of dropped) {
      const used = await this.db.tagAssignment.count({ where: { keyId: id, ...(isCore(entity) ? { [ENTITY[entity].column]: { not: null } } : { externalType: entity }) } });
      if (used > 0) throw new TagValidationError(`"${current.name}" is still used on ${used} ${this.pluralOf(entity)}`);
    }
    if (current.multi && !next.multi) await this.assertSingleValued(current);
    try {
      await this.db.$transaction([
        this.db.tagKey.updateMany({
          where: { id },
          data: { ...stored(next), normalized: fold(next.name) } as never,
        }),
        ...(current.multi !== next.multi
          ? [this.db.$executeRawUnsafe(
              `UPDATE "tag_assignments" SET "slot" = ${next.multi ? '"valueId"' : `''`} WHERE "tenantId" = $1 AND "keyId" = $2`,
              getCurrentTenantId(), id,
            )]
          : []),
      ]);
    } catch (err) {
      if (isDuplicate(err)) throw new TagValidationError(`Tag key "${next.name}" already exists`);
      throw err;
    }
    const changes = diffFields(
      { ...current, appliesTo: current.appliesTo.join(', '), requiredOn: current.requiredOn.join(', ') },
      { ...current, ...next, appliesTo: next.appliesTo.join(', '), requiredOn: next.requiredOn.join(', ') },
    );
    if (changes.length > 0) {
      recordAudit({
        action: 'tag_key.updated', entityType: 'tag_key', entityId: id, entityLabel: next.name,
        summary: `Updated tag key "${next.name}"`, changes,
      });
    }
    return { ...current, ...next };
  }

  async reorderKeys(order: readonly string[]): Promise<void> {
    const ids = (await this.keys()).map((k) => k.id);
    if (order.length !== ids.length || new Set(order).size !== ids.length || !ids.every((id) => order.includes(id))) {
      throw new TagValidationError('The list of keys has changed. Reload and try again');
    }
    await this.db.$transaction(order.map((id, position) => this.db.tagKey.updateMany({ where: { id }, data: { position } })));
  }

  private async assertSingleValued(key: TagKeyInfo): Promise<void> {
    const rows = await this.db.tagAssignment.findMany({ where: { keyId: key.id }, select: OBJECT_COLUMNS });
    const counts = new Map<string, { object: TaggedObject; n: number }>();
    for (const object of rows.map(objectOf)) {
      counts.set(keyOf(object), { object, n: (counts.get(keyOf(object))?.n ?? 0) + 1 });
    }
    const several = [...counts.values()].filter((c) => c.n > 1).map((c) => c.object);
    if (several.length === 0) return;
    const shown = several.slice(0, 10);
    const labels = await this.labels(shown);
    const more = several.length > 10 ? ` and ${several.length - 10} more` : '';
    throw new TagValidationError(`These hold several "${key.name}" values: ${shown.map((o) => labels.get(keyOf(o)) ?? o.id).join(', ')}${more}`);
  }

  async deleteKey(id: string): Promise<void> {
    const key = await this.key(id);
    if (key.isDefault) throw new TagValidationError('The default key cannot be deleted');
    const rows = await this.db.tagAssignment.findMany({ where: { keyId: id }, select: OBJECT_COLUMNS });
    await this.db.tagKey.deleteMany({ where: { id } });
    await this.mirrorRows(rows);
    recordAudit({
      action: 'tag_key.deleted', entityType: 'tag_key', entityId: id, entityLabel: key.name,
      summary: `Deleted tag key "${key.name}" from ${rows.length} objects`,
    });
  }

  private async value(id: string): Promise<{ id: string; keyId: string; value: string; normalized: string }> {
    const row = await this.db.tagValue.findFirst({ where: { id } });
    if (!row) throw new TagValidationError('Tag value not found');
    return row;
  }

  private assignments(valueIds: readonly string[]): Promise<AssignmentRow[]> {
    return this.db.tagAssignment.findMany({
      where: { valueId: { in: [...valueIds] } },
      include: { value: { select: { value: true } } },
    }) as Promise<AssignmentRow[]>;
  }

  async addValue(keyId: string, input: string): Promise<{ id: string; value: string }> {
    const key = await this.key(keyId);
    const [value] = normalizeTags([input]);
    if (!value) throw new TagValidationError('Value is required');
    const existing = await this.db.tagValue.findFirst({ where: { keyId, normalized: fold(value) } });
    if (existing) throw new TagValidationError(`"${existing.value}" is already listed under "${key.name}"`);
    try {
      const row = await this.db.tagValue.create({ data: { keyId, value, normalized: fold(value) } as never });
      recordAudit({
        action: 'tag_value.created', entityType: 'tag_value', entityId: row.id, entityLabel: value,
        summary: `Added tag "${value}" to key "${key.name}"`,
      });
      return { id: row.id, value };
    } catch (err) {
      if (isDuplicate(err)) throw new TagValidationError(`"${value}" is already listed under "${key.name}"`);
      throw err;
    }
  }

  async renameValue(id: string, input: string): Promise<void> {
    const current = await this.value(id);
    const [value] = normalizeTags([input]);
    if (!value) throw new TagValidationError('Value is required');
    if (value === current.value) return;
    const rows = await this.assignments([id]);
    const existing = await this.db.tagValue.findFirst({ where: { keyId: current.keyId, normalized: fold(value), id: { not: id } } });
    if (existing) await this.reassign(rows, await this.key(current.keyId), existing.id, [id]);
    else await this.db.tagValue.updateMany({ where: { id }, data: { value, normalized: fold(value) } });
    await this.mirrorRows(rows);
    recordAudit({
      action: existing ? 'tag_value.merged' : 'tag_value.renamed', entityType: 'tag_value', entityId: id, entityLabel: value,
      summary: existing ? `Merged tag "${current.value}" into "${existing.value}"` : `Renamed tag "${current.value}" to "${value}"`,
      changes: [{ field: 'value', before: current.value, after: existing?.value ?? value }],
    });
  }

  // Points assignments at another value; an object already holding it keeps a single assignment.
  private async reassign(rows: readonly AssignmentRow[], key: TagKeyInfo, valueId: string, dropValues: string[] = []): Promise<void> {
    const held = new Set((await this.assignments([valueId])).map((r) => keyOf(objectOf(r))));
    const duplicate = rows.filter((r) => held.has(keyOf(objectOf(r)))).map((r) => r.id);
    const moving = rows.filter((r) => !held.has(keyOf(objectOf(r)))).map((r) => r.id);
    await this.db.$transaction([
      ...chunks(duplicate).map((ids) => this.db.tagAssignment.deleteMany({ where: { id: { in: ids } } })),
      ...chunks(moving).map((ids) => this.db.tagAssignment.updateMany({
        where: { id: { in: ids } }, data: { keyId: key.id, valueId, slot: slotOf(key, valueId) },
      })),
      ...(dropValues.length > 0 ? [this.db.tagValue.deleteMany({ where: { id: { in: dropValues } } })] : []),
    ]);
  }

  async moveValues(valueIds: string[], toKeyId: string): Promise<{ moved: number; conflicts: MoveConflict[] }> {
    const target = await this.key(toKeyId);
    const sources = await this.db.tagValue.findMany({ where: { id: { in: valueIds }, keyId: { not: toKeyId } } });
    const rows = await this.assignments(sources.map((s) => s.id));
    const incoming = new Map<string, Set<string>>();
    for (const row of rows) {
      const id = keyOf(objectOf(row));
      incoming.set(id, (incoming.get(id) ?? new Set()).add(fold(row.value.value)));
    }
    const occupied = new Map<string, string>();
    if (!target.multi) {
      const held = (await this.db.tagAssignment.findMany({
        where: { keyId: toKeyId }, include: { value: { select: { value: true } } },
      })) as AssignmentRow[];
      for (const row of held) occupied.set(keyOf(objectOf(row)), fold(row.value.value));
    }
    const isConflict = (row: AssignmentRow) => {
      const object = objectOf(row);
      const id = keyOf(object);
      if (!target.appliesTo.includes(object.entity)) return true;
      if (target.multi) return false;
      const there = occupied.get(id);
      return incoming.get(id)!.size > 1 || (there !== undefined && there !== fold(row.value.value));
    };
    const blocked = rows.filter(isConflict);
    const blockedIds = new Set(blocked.map((r) => r.id));
    let moved = 0;
    for (const source of sources) {
      const own = rows.filter((r) => r.valueId === source.id);
      const free = own.filter((r) => !blockedIds.has(r.id));
      if (own.length > 0 && free.length === 0) continue;
      await this.db.tagValue.createMany({
        data: [{ keyId: toKeyId, value: source.value, normalized: source.normalized }] as never, skipDuplicates: true,
      });
      const into = (await this.db.tagValue.findFirst({ where: { keyId: toKeyId, normalized: source.normalized } }))!;
      await this.reassign(free, target, into.id, free.length === own.length ? [source.id] : []);
      moved += free.length;
    }
    await this.mirrorRows(rows);
    const labels = await this.labels(blocked.map(objectOf));
    if (sources.length > 0) {
      recordAudit({
        action: 'tag_value.moved', entityType: 'tag_key', entityId: target.id, entityLabel: target.name,
        summary: `Moved ${sources.map((s) => `"${s.value}"`).join(', ')} to tag key "${target.name}" on ${moved} objects`,
      });
    }
    return {
      moved,
      conflicts: blocked.map((row) => {
        const { entity, id } = objectOf(row);
        return { entity, id, label: labels.get(keyOf({ entity, id })) ?? id, value: row.value.value };
      }),
    };
  }

  async deleteValue(id: string): Promise<void> {
    const current = await this.value(id);
    const rows = await this.assignments([id]);
    await this.db.tagValue.deleteMany({ where: { id } });
    await this.mirrorRows(rows);
    recordAudit({
      action: 'tag_value.deleted', entityType: 'tag_value', entityId: id, entityLabel: current.value,
      summary: `Deleted tag "${current.value}" from ${rows.length} objects`,
    });
  }
}
