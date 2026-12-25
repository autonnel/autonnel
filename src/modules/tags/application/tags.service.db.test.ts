// @vitest-environment node
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { getBasePrisma } from '@/lib/db';
import { runWithContext } from '@/lib/tenant/context';
import { getTenantPrisma } from '@/modules/platform/infra/prisma-tenant-extension';
import { recordAudit } from '@/lib/audit/record';
import { TagsService, type TagPluginType } from './tags.service';

vi.mock('@/lib/audit/record', async (original) => ({ ...(await original<object>()), recordAudit: vi.fn() }));

// Runs against a local database: LOCAL_DB=<connection string> npx vitest run <this file>.
const LOCAL_DB = process.env.LOCAL_DB;
const TENANT = 'tags-db-test';
const base = () => getBasePrisma() as any;
const THING = 'plugin:test-thing';
const THINGS: TagPluginType = {
  id: THING, label: 'Things', plural: 'things', requirable: false,
  labels: async (ids) => new Map(ids.map((id) => [id, `Thing ${id}`])),
};
const inTenant = <T>(run: (tags: TagsService) => Promise<T>, tenantId = TENANT, types: TagPluginType[] = []): Promise<T> =>
  runWithContext({ tenantId, principal: null }, () => run(new TagsService(getTenantPrisma(), types))) as Promise<T>;
const withThings = <T>(run: (tags: TagsService) => Promise<T>, tenantId = TENANT) => inTenant(run, tenantId, [THINGS]);
const owner = (over: object = {}, tenantId = TENANT) =>
  withThings((t) => t.createKey({ name: 'Owner', multi: false, requiredOn: [], appliesTo: [THING], ...over }), tenantId);

const funnel = async (id: string) => void (await base().funnel.create({ data: { id, tenantId: TENANT, name: `Funnel ${id}` } }));
const order = async (id: string, updatedAt: Date) =>
  void (await base().order.create({
    data: { id, tenantId: TENANT, orderNumber: id, saleRef: id, capturedTotal: 100, currencyCode: 'USD', customerEmail: 'a@b.c', lines: [], updatedAt },
  }));
const account = async (id: string) =>
  void (await base().adAccountConnection.create({
    data: { id, tenantId: TENANT, platform: 'META', externalAccountId: id, displayName: `Account ${id}`, status: 'ACTIVE', accessToken: {}, refreshToken: {}, accessTokenExpiresAt: new Date() },
  }));
const project = (over: object = {}) => inTenant((t) => t.createKey({ name: 'Project', multi: false, requiredOn: [], appliesTo: ['funnel'], ...over }));
const attrs = async (id: string) => (await inTenant((t) => t.attributesOf('funnel', [id]))).get(id);
const valueIds = async (key: string, ...values: string[]) =>
  (await inTenant((t) => t.overview())).find((k) => k.name === key)!.values.filter((v) => values.includes(v.value)).map((v) => v.id);

async function clear() {
  for (const t of [TENANT, `${TENANT}-2`]) {
    await base().tagKey.deleteMany({ where: { tenantId: t } });
    await base().funnel.deleteMany({ where: { tenantId: t } });
    await base().order.deleteMany({ where: { tenantId: t } });
    await base().adAccountConnection.deleteMany({ where: { tenantId: t } });
  }
}

describe.skipIf(!LOCAL_DB)('TagsService', () => {
  beforeAll(() => {
    process.env.DATABASE_URL = LOCAL_DB;
  });
  beforeEach(async () => {
    vi.mocked(recordAudit).mockClear();
    await clear();
    await funnel('tf1');
    await funnel('tf2');
  });
  afterAll(clear);

  it('creates the default key once for a new tenant', async () => {
    const [a] = await Promise.all([inTenant((t) => t.keys()), inTenant((t) => t.keys())]);
    expect(a).toMatchObject([{ name: 'name', multi: true, requiredOn: [], isDefault: true, appliesTo: ['funnel', 'order', 'ad_account'] }]);
    expect(await base().tagKey.count({ where: { tenantId: TENANT } })).toBe(1);
  });

  it('a restricted key takes only listed values, on every write path', async () => {
    const key = await project({ restricted: true });
    expect(key.restricted).toBe(true);
    await expect(inTenant((t) => t.set('funnel', 'tf1', { Project: ['Alpha'] }))).rejects.toThrow('"Alpha" is not one of the listed values of "Project"');
    await expect(inTenant((t) => t.checkRequired('funnel', { Project: ['Alpha'] }))).rejects.toThrow('not one of the listed values');
    await inTenant((t) => t.addValue(key.id, ' Alpha '));
    await expect(inTenant((t) => t.addValue(key.id, 'alpha'))).rejects.toThrow('"Alpha" is already listed under "Project"');
    expect(await inTenant((t) => t.set('funnel', 'tf1', { Project: ['alpha'] }))).toEqual({ Project: ['Alpha'] });
    expect(await base().tagValue.count({ where: { tenantId: TENANT, keyId: key.id } })).toBe(1);

    const owner = await inTenant((t) => t.createKey({ name: 'Owner', multi: true, requiredOn: [], appliesTo: ['order'], restricted: true }));
    await order('to1', new Date());
    await expect(inTenant((t) => t.changeOrders(['to1'], 'Owner', { add: ['Maria'], remove: [] }))).rejects.toThrow('not one of the listed values');
    await inTenant((t) => t.addValue(owner.id, 'Maria'));
    await inTenant((t) => t.changeOrders(['to1'], 'Owner', { add: ['Maria'], remove: [] }));
    expect((await inTenant((t) => t.attributesOf('order', ['to1']))).get('to1')).toEqual({ Owner: ['Maria'] });
  });

  it('lists every value of a restricted key as an option, used elsewhere or not', async () => {
    const key = await inTenant((t) => t.createKey({ name: 'Project', multi: false, requiredOn: [], appliesTo: ['funnel', 'order'] }));
    await order('to2', new Date());
    await inTenant((t) => t.set('order', 'to2', { Project: ['OrderOnly'] }));
    const options = async () => (await inTenant((t) => t.optionGroups('funnel'))).find((g) => g.key === 'Project')!;
    expect((await options()).options).toEqual([]);
    await inTenant((t) => t.updateKey(key.id, { restricted: true }));
    expect(await options()).toMatchObject({ restricted: true, options: [{ value: 'OrderOnly' }] });
    await inTenant((t) => t.updateKey(key.id, { name: 'Project2' }));
    expect((await inTenant((t) => t.keys())).find((k) => k.id === key.id)!.restricted).toBe(true);
  });

  it('replaces only the keys sent and clears with an empty list', async () => {
    await project();
    await inTenant((t) => t.set('funnel', 'tf1', { Project: ['A'], name: ['x', 'y'] }));
    expect(await inTenant((t) => t.set('funnel', 'tf1', { project: ['B'] }))).toEqual({ name: ['x', 'y'], Project: ['B'] });
    expect(await inTenant((t) => t.set('funnel', 'tf1', { name: [] }))).toEqual({ Project: ['B'] });
  });

  it('reuses the stored spelling', async () => {
    await inTenant((t) => t.set('funnel', 'tf1', { name: ['HY'] }));
    expect(await inTenant((t) => t.set('funnel', 'tf2', { name: ['hy'] }))).toEqual({ name: ['HY'] });
  });

  it('rejects unknown keys, keys of another type and two values on a single key', async () => {
    await project();
    await expect(inTenant((t) => t.set('funnel', 'tf1', { Nope: ['A'] }))).rejects.toThrow('Unknown tag key "Nope"');
    await expect(inTenant((t) => t.set('funnel', 'tf1', { Project: ['A', 'B'] }))).rejects.toThrow('"Project" takes one value');
    await order('to1', new Date());
    await expect(inTenant((t) => t.set('order', 'to1', { Project: ['A'] }))).rejects.toThrow('Unknown tag key "Project"');
  });

  it('limits an object to 20 values over all keys', async () => {
    await project();
    await inTenant((t) => t.set('funnel', 'tf1', { Project: ['A'] }));
    const many = Array.from({ length: 20 }, (_, i) => `v${i}`);
    await expect(inTenant((t) => t.set('funnel', 'tf1', { name: many }))).rejects.toThrow('at most 20');
  });

  it('keeps one value row when two saves add the same new value', async () => {
    await Promise.all(['tf1', 'tf2'].map((id) => inTenant((t) => t.set('funnel', id, { name: ['new'] }))));
    expect(await base().tagValue.count({ where: { tenantId: TENANT, normalized: 'new' } })).toBe(1);
    expect([await attrs('tf1'), await attrs('tf2')]).toEqual([{ name: ['new'] }, { name: ['new'] }]);
  });

  it('refuses a second value of a single key in the database', async () => {
    const key = await project();
    await inTenant((t) => t.set('funnel', 'tf1', { Project: ['A'] }));
    const value = await base().tagValue.create({ data: { tenantId: TENANT, keyId: key.id, value: 'B', normalized: 'b' } });
    await expect(base().tagAssignment.create({ data: { tenantId: TENANT, keyId: key.id, valueId: value.id, funnelId: 'tf1' } })).rejects.toThrow();
  });

  it('deletes assignments with the funnel', async () => {
    await inTenant((t) => t.set('funnel', 'tf1', { name: ['x'] }));
    await base().funnel.delete({ where: { id: 'tf1' } });
    expect(await base().tagAssignment.count({ where: { tenantId: TENANT } })).toBe(0);
  });

  it('requires a key when tags change, and not when nothing changes', async () => {
    await inTenant((t) => t.set('funnel', 'tf1', { name: ['x'] }));
    await project({ requiredOn: ['funnel'] });
    await expect(inTenant((t) => t.checkRequired('funnel', {}))).rejects.toThrow('"Project" is required');
    await expect(inTenant((t) => t.set('funnel', 'tf1', { name: ['y'] }))).rejects.toThrow('"Project" is required');
    expect(await inTenant((t) => t.set('funnel', 'tf1', { name: ['X'] }))).toEqual({ name: ['x'] });
    expect(await inTenant((t) => t.set('funnel', 'tf1', { Project: ['A'], name: ['y'] }))).toEqual({ name: ['y'], Project: ['A'] });
  });

  it('validates key definitions', async () => {
    await project();
    await expect(project({ name: 'project' })).rejects.toThrow('already exists');
    await expect(project({ name: 'a:b' })).rejects.toThrow('colon');
    await expect(project({ name: 'O', appliesTo: ['order'], requiredOn: ['funnel'] })).rejects.toThrow('"O" can only be required on types it is used on');
    await expect(project({ name: 'Q', appliesTo: ['funnel', 'order'], requiredOn: ['order'] })).rejects.toThrow('Orders cannot be required');
    await expect(project({ name: 'P', appliesTo: [] })).rejects.toThrow('at least one');
  });

  it('reorders keys and refuses a stale list', async () => {
    const key = await project();
    const first = (await inTenant((t) => t.keys()))[0];
    await inTenant((t) => t.reorderKeys([key.id, first.id]));
    expect((await inTenant((t) => t.keys())).map((k) => k.name)).toEqual(['Project', 'name']);
    await expect(inTenant((t) => t.reorderKeys([key.id]))).rejects.toThrow('has changed');
    await expect(inTenant((t) => t.reorderKeys([key.id, key.id]))).rejects.toThrow('has changed');
  });

  it('refuses to make a key single while an object holds several values', async () => {
    const [key] = await inTenant((t) => t.keys());
    await inTenant((t) => t.set('funnel', 'tf1', { name: ['x', 'y'] }));
    await expect(inTenant((t) => t.updateKey(key.id, { multi: false }))).rejects.toThrow('Funnel tf1');
    await inTenant((t) => t.set('funnel', 'tf1', { name: ['x'] }));
    await inTenant((t) => t.updateKey(key.id, { multi: false }));
    await expect(inTenant((t) => t.set('funnel', 'tf1', { name: ['x', 'y'] }))).rejects.toThrow('takes one value');
    expect(await inTenant((t) => t.set('funnel', 'tf1', { name: ['z'] }))).toEqual({ name: ['z'] });
    await inTenant((t) => t.updateKey(key.id, { multi: true }));
    expect(await inTenant((t) => t.set('funnel', 'tf1', { name: ['z', 'x'] }))).toEqual({ name: ['z', 'x'] });
  });

  it('moves values to a single key and reports conflicts', async () => {
    const key = await project();
    await inTenant((t) => t.set('funnel', 'tf1', { name: ['A', 'keep'] }));
    await inTenant((t) => t.set('funnel', 'tf2', { name: ['A'], Project: ['B'] }));
    const result = await inTenant(async (t) => t.moveValues(await valueIds('name', 'A'), key.id));
    expect(result).toEqual({ moved: 1, conflicts: [{ entity: 'funnel', id: 'tf2', label: 'Funnel tf2', value: 'A' }] });
    expect(await attrs('tf1')).toEqual({ name: ['keep'], Project: ['A'] });
    expect(await attrs('tf2')).toEqual({ name: ['A'], Project: ['B'] });
  });

  it('keeps both values in place when one object holds two values moving to a single key', async () => {
    const key = await project();
    await inTenant((t) => t.set('funnel', 'tf1', { name: ['A', 'B'] }));
    const result = await inTenant(async (t) => t.moveValues(await valueIds('name', 'A', 'B'), key.id));
    expect(result.moved).toBe(0);
    expect(result.conflicts.map((c) => c.value).sort()).toEqual(['A', 'B']);
    expect(await attrs('tf1')).toEqual({ name: ['A', 'B'] });
    expect(await valueIds('Project', 'A', 'B')).toEqual([]);
  });

  it('reports objects the target key does not apply to, and drops emptied values', async () => {
    const key = await project();
    await order('to1', new Date());
    await inTenant((t) => t.set('order', 'to1', { name: ['A'] }));
    await inTenant((t) => t.set('funnel', 'tf1', { name: ['B'] }));
    const result = await inTenant(async (t) => t.moveValues(await valueIds('name', 'A', 'B'), key.id));
    expect(result).toEqual({ moved: 1, conflicts: [{ entity: 'order', id: 'to1', label: 'to1', value: 'A' }] });
    expect(await valueIds('name', 'A', 'B')).toHaveLength(1);
  });

  it('renames a value and merges into an existing spelling', async () => {
    await inTenant((t) => t.set('funnel', 'tf1', { name: ['a', 'b'] }));
    await inTenant((t) => t.set('funnel', 'tf2', { name: ['a'] }));
    const [a] = await valueIds('name', 'a');
    await inTenant((t) => t.renameValue(a, 'A'));
    expect(await attrs('tf2')).toEqual({ name: ['A'] });
    await inTenant((t) => t.renameValue(a, 'b'));
    expect([await attrs('tf1'), await attrs('tf2')]).toEqual([{ name: ['b'] }, { name: ['b'] }]);
  });

  it('never deletes the default key and keeps other tenants apart', async () => {
    const [key] = await inTenant((t) => t.keys());
    await expect(inTenant((t) => t.deleteKey(key.id))).rejects.toThrow('default');
    await expect(inTenant((t) => t.deleteKey(key.id), `${TENANT}-2`)).rejects.toThrow('not found');
    const own = await project();
    await inTenant((t) => t.set('funnel', 'tf1', { Project: ['A'] }));
    await inTenant((t) => t.deleteKey(own.id));
    expect(await attrs('tf1')).toEqual({});
  });

  it('mirrors every value to the old columns without touching the order timestamp', async () => {
    const at = new Date('2026-11-01T00:00:00.000Z');
    await order('to1', at);
    await project();
    await inTenant((t) => t.set('order', 'to1', { name: ['VIP'] }));
    await inTenant((t) => t.set('funnel', 'tf1', { name: ['x'], Project: ['A'] }));
    expect(await base().order.findFirst({ where: { id: 'to1' }, select: { tags: true, updatedAt: true } })).toEqual({ tags: ['VIP'], updatedAt: at });
    const tags = async (id: string) => (await base().funnel.findFirst({ where: { id } })).tags;
    expect(await tags('tf1')).toEqual(['x', 'A']);
    await inTenant(async (t) => t.renameValue((await valueIds('Project', 'A'))[0], 'Alpha'));
    expect(await tags('tf1')).toEqual(['x', 'Alpha']);
    await inTenant(async (t) => t.deleteValue((await valueIds('name', 'x'))[0]));
    expect(await tags('tf1')).toEqual(['Alpha']);
    await inTenant((t) => t.set('order', 'to1', { name: [] }));
    expect((await base().order.findFirst({ where: { id: 'to1' } })).tags).toEqual([]);
  });

  it('suggests only values used on the type, or used nowhere', async () => {
    await order('to1', new Date());
    await inTenant((t) => t.set('order', 'to1', { name: ['refused'] }));
    await inTenant((t) => t.set('funnel', 'tf1', { name: ['vsl'] }));
    expect(await inTenant((t) => t.optionGroups('funnel'))).toEqual([{ key: 'name', single: false, restricted: false, options: [{ value: 'vsl' }] }]);
  });

  it('tags ad accounts with the same keys and values as funnels', async () => {
    await account('ta1');
    await project({ appliesTo: ['funnel', 'ad_account'], requiredOn: ['funnel'] });
    await inTenant((t) => t.set('funnel', 'tf1', { Project: ['A'] }));
    expect(await inTenant((t) => t.set('ad_account', 'ta1', { Project: ['a'], name: ['main'] }))).toEqual({ name: ['main'], Project: ['A'] });
    expect(await base().tagValue.count({ where: { tenantId: TENANT, normalized: 'a' } })).toBe(1);
    await base().adAccountConnection.delete({ where: { id: 'ta1' } });
    expect(await base().tagAssignment.count({ where: { tenantId: TENANT } })).toBe(1);
  });

  it('requires a key only on the types listed in requiredOn', async () => {
    await account('ta1');
    await project({ appliesTo: ['funnel', 'ad_account'], requiredOn: ['funnel'] });
    expect(await inTenant((t) => t.set('ad_account', 'ta1', { name: ['main'] }))).toEqual({ name: ['main'] });
    await expect(inTenant((t) => t.set('funnel', 'tf1', { name: ['main'] }))).rejects.toThrow('"Project" is required');
  });

  it('keeps the pre-1.36 required column in step with requiredOn', async () => {
    const key = await project({ requiredOn: ['funnel'] });
    expect(key.requiredOn).toEqual(['funnel']);
    expect((await base().tagKey.findUnique({ where: { id: key.id } })).required).toBe(true);
    await inTenant((t) => t.updateKey(key.id, { requiredOn: [] }));
    expect((await base().tagKey.findUnique({ where: { id: key.id } })).required).toBe(false);
  });

  it('drops a type from requiredOn when the key stops being used on it', async () => {
    const key = await project({ appliesTo: ['funnel', 'order'], requiredOn: ['funnel'] });
    expect(await inTenant((t) => t.updateKey(key.id, { appliesTo: ['order'] }))).toMatchObject({ appliesTo: ['order'], requiredOn: [] });
    await expect(inTenant((t) => t.updateKey(key.id, { requiredOn: ['funnel'] }))).rejects.toThrow('can only be required on types it is used on');
  });

  it('refuses key names that every object already has', async () => {
    for (const name of ['constructor', '__proto__', 'toString']) {
      await expect(project({ name })).rejects.toThrow('cannot be used as a key name');
    }
  });

  it('changes one key on many orders in a fixed number of statements', async () => {
    const ids = Array.from({ length: 30 }, (_, i) => `to-bulk-${i}`);
    for (const id of ids) await order(id, new Date());
    await inTenant((t) => t.set('order', ids[0], { name: ['old', 'keep'] }));
    let statements = 0;
    await inTenant((t) => {
      const db = (t as any).db;
      const counted = new Proxy(db, { get: (target, model) => {
        const value = target[model];
        if (typeof value === 'function') return (...args: unknown[]) => { statements += 1; return value.apply(target, args); };
        return new Proxy(value, { get: (m, op) => (typeof m[op] === 'function' ? (...args: unknown[]) => { statements += 1; return m[op](...args); } : m[op]) });
      } });
      return new TagsService(counted).changeOrders(ids, 'name', { add: ['VIP'], remove: ['OLD'] });
    });
    expect(statements).toBeLessThan(15);
    const held = await inTenant((t) => t.attributesOf('order', ids));
    expect(held.get(ids[0])).toEqual({ name: ['keep', 'VIP'] });
    expect(held.get(ids[29])).toEqual({ name: ['VIP'] });
    expect((await base().order.findUnique({ where: { id: ids[0] } })).tags).toEqual(['keep', 'VIP']);
  });

  it('audits order and ad account tags, not an unchanged save', async () => {
    await order('to1', new Date());
    await account('ta1');
    vi.mocked(recordAudit).mockClear();
    await inTenant((t) => t.set('order', 'to1', { name: ['A'] }));
    await inTenant((t) => t.set('order', 'to1', { name: ['a'] }));
    await inTenant((t) => t.set('ad_account', 'ta1', { name: ['B'] }));
    expect(vi.mocked(recordAudit).mock.calls.map(([e]) => [e.action, e.entityId, e.entityLabel, e.changes])).toEqual([
      ['order.tags_changed', 'to1', 'to1', [{ field: 'name', before: null, after: 'A' }]],
      ['ad_account.tags_changed', 'ta1', 'Account ta1', [{ field: 'name', before: null, after: 'B' }]],
    ]);
  });

  it('names an ad account in a move conflict', async () => {
    await account('ta1');
    const key = await project();
    await inTenant((t) => t.set('ad_account', 'ta1', { name: ['A'] }));
    const { conflicts } = await inTenant(async (t) => t.moveValues(await valueIds('name', 'A'), key.id));
    expect(conflicts).toEqual([{ entity: 'ad_account', id: 'ta1', label: 'Account ta1', value: 'A' }]);
  });

  it('copies every key to another funnel without the required check', async () => {
    await inTenant((t) => t.set('funnel', 'tf1', { name: ['x', 'y'] }));
    await project({ requiredOn: ['funnel'] });
    await inTenant((t) => t.copy('funnel', 'tf1', 'tf2'));
    expect(await attrs('tf2')).toEqual({ name: ['x', 'y'] });
    expect((await base().funnel.findFirst({ where: { id: 'tf2' } })).tags).toEqual(['x', 'y']);
  });

  it('audits key and value changes', async () => {
    const key = await project();
    await inTenant((t) => t.updateKey(key.id, { name: 'Client' }));
    const calls = vi.mocked(recordAudit).mock.calls.map(([e]) => [e.action, e.entityType, e.entityLabel]);
    expect(calls).toEqual([['tag_key.created', 'tag_key', 'Project'], ['tag_key.updated', 'tag_key', 'Client']]);
  });

  describe('plugin types', () => {
    it('lists core types first', async () => {
      expect((await withThings(async (t) => t.types())).map((t) => t.id)).toEqual(['funnel', 'order', 'ad_account', THING]);
    });

    it('tags plugin objects under the same keys and rules', async () => {
      const key = await owner({ restricted: true });
      await withThings((t) => t.addValue(key.id, 'Maria'));
      expect(await withThings((t) => t.set(THING, 'x/1', { Owner: ['maria'] }))).toEqual({ Owner: ['Maria'] });
      expect(await withThings((t) => t.attributesOf(THING, ['x/1', 'x/2']))).toEqual(new Map([['x/1', { Owner: ['Maria'] }], ['x/2', {}]]));
      await expect(withThings((t) => t.set(THING, 'x/1', { Owner: ['Bob'] }))).rejects.toThrow('"Bob" is not one of the listed values of "Owner"');
      await expect(withThings((t) => t.set('funnel', 'tf1', { Owner: ['Maria'] }))).rejects.toThrow('Unknown tag key "Owner"');
      expect(await withThings((t) => t.set(THING, 'x/1', { Owner: [] }))).toEqual({});
    });

    it('replaces a single value and leaves another object with the same id alone', async () => {
      await owner({ appliesTo: ['funnel', THING] });
      await withThings((t) => t.set('funnel', 'tf1', { Owner: ['Maria'] }));
      await withThings((t) => t.set(THING, 'tf1', { Owner: ['Bob'] }));
      expect(await withThings((t) => t.set(THING, 'tf1', { Owner: ['Eve'] }))).toEqual({ Owner: ['Eve'] });
      expect(await attrs('tf1')).toEqual({ Owner: ['Maria'] });
    });

    it('counts, renames, merges and moves values held by plugin objects', async () => {
      const key = await owner({ multi: true });
      const single = await owner({ name: 'Lead' });
      await withThings((t) => t.set(THING, 'x/1', { Owner: ['A', 'B'], Lead: ['Z'] }));
      await withThings((t) => t.set(THING, 'x/2', { Owner: ['A'] }));
      const values = async () => (await withThings((t) => t.overview())).find((k) => k.id === key.id)!.values;
      expect((await values()).map((v) => [v.value, v.counts[THING], v.counts.funnel])).toEqual([['A', 2, 0], ['B', 1, 0]]);
      await withThings(async (t) => t.renameValue((await values())[1].id, 'a'));
      expect((await values()).map((v) => [v.value, v.counts[THING]])).toEqual([['A', 2]]);
      const result = await withThings(async (t) => t.moveValues([(await values())[0].id], single.id));
      expect(result).toEqual({ moved: 1, conflicts: [{ entity: THING, id: 'x/1', label: 'Thing x/1', value: 'A' }] });
      expect((await withThings((t) => t.attributesOf(THING, ['x/2']))).get('x/2')).toEqual({ Lead: ['A'] });
    });

    it('does not suggest a value only plugin objects use on funnels', async () => {
      await owner({ appliesTo: ['funnel', THING] });
      await withThings((t) => t.set(THING, 'x/1', { Owner: ['Maria'] }));
      const options = (await withThings((t) => t.optionGroups('funnel'))).find((g) => g.key === 'Owner')!.options;
      expect(options).toEqual([]);
    });

    it('keeps the same external id apart between tenants', async () => {
      const other = `${TENANT}-2`;
      await owner();
      await owner({}, other);
      await withThings((t) => t.set(THING, 'x/1', { Owner: ['Maria'] }));
      await withThings((t) => t.set(THING, 'x/1', { Owner: ['Bob'] }), other);
      expect((await withThings((t) => t.attributesOf(THING, ['x/1']))).get('x/1')).toEqual({ Owner: ['Maria'] });
      expect((await withThings((t) => t.attributesOf(THING, ['x/1']), other)).get('x/1')).toEqual({ Owner: ['Bob'] });
    });

    it('refuses to require a key on a plugin type, and to use an unknown type', async () => {
      await expect(owner({ requiredOn: [THING] })).rejects.toThrow('Things cannot be required: they are created automatically');
      await expect(inTenant((t) => t.createKey({ name: 'O', multi: false, requiredOn: [], appliesTo: [THING] }))).rejects.toThrow('at least one type');
    });

    it('keeps a plugin type on a key while the plugin is not registered', async () => {
      const key = await owner({ appliesTo: ['funnel', THING], multi: true });
      await withThings((t) => t.set(THING, 'x/1', { Owner: ['Maria', 'Bob'] }));
      expect((await inTenant((t) => t.updateKey(key.id, { name: 'Boss', appliesTo: ['funnel'] }))).appliesTo).toEqual(['funnel', THING]);
      await expect(inTenant((t) => t.updateKey(key.id, { multi: false }))).rejects.toThrow('several "Boss" values: x/1');
      expect((await inTenant((t) => t.overview())).find((k) => k.id === key.id)!.values).toHaveLength(2);
      const [name] = await inTenant((t) => t.keys());
      const moved = await inTenant(async (t) => t.moveValues(await valueIds('Boss', 'Maria'), name.id));
      expect(moved.conflicts).toEqual([{ entity: THING, id: 'x/1', label: 'x/1', value: 'Maria' }]);
    });

    it('refuses to drop a plugin type that is still used', async () => {
      const key = await owner({ appliesTo: ['funnel', THING] });
      await withThings((t) => t.set(THING, 'x/1', { Owner: ['Maria'] }));
      await expect(withThings((t) => t.updateKey(key.id, { appliesTo: ['funnel'] }))).rejects.toThrow('"Owner" is still used on 1 things');
    });

    it('does not apply the default key to plugin types until it is ticked', async () => {
      const [key] = await withThings((t) => t.keys());
      expect(await withThings((t) => t.keys(THING))).toEqual([]);
      const core = ['funnel', 'order', 'ad_account'] as const;
      expect((await withThings((t) => t.updateKey(key.id, { appliesTo: [...core, THING] }))).appliesTo).toEqual([...core, THING]);
      expect((await withThings((t) => t.updateKey(key.id, { appliesTo: [...core] }))).appliesTo).toEqual([...core]);
      await expect(withThings((t) => t.updateKey(key.id, { appliesTo: ['funnel'] }))).rejects.toThrow('The default key applies to every type');
    });

    it('audits a plugin object change', async () => {
      await owner();
      vi.mocked(recordAudit).mockClear();
      await withThings((t) => t.set(THING, 'x/1', { Owner: ['Maria'] }));
      expect(vi.mocked(recordAudit).mock.calls[0][0]).toMatchObject({
        action: 'plugin_object.tags_changed', entityType: THING, entityId: 'x/1', entityLabel: 'Thing x/1',
        changes: [{ field: 'Owner', before: null, after: 'Maria' }],
      });
    });
  });

  it('uses the name the caller knows for the audit entry instead of asking the plugin', async () => {
    await owner();
    const labels = vi.fn(THINGS.labels);
    await inTenant((t) => t.set(THING, 'x1', { Owner: ['Maria'] }, 'Known'), TENANT, [{ ...THINGS, labels }]);
    expect(labels).not.toHaveBeenCalled();
    expect(recordAudit).toHaveBeenLastCalledWith(expect.objectContaining({ entityId: 'x1', entityLabel: 'Known' }));
  });

  it('reports a stored tag as stored when only its name cannot be read', async () => {
    await owner();
    const broken = { ...THINGS, labels: async () => { throw new Error('down'); } };
    expect(await inTenant((t) => t.set(THING, 'x1', { Owner: ['Maria'] }), TENANT, [broken])).toEqual({ Owner: ['Maria'] });
    expect(recordAudit).toHaveBeenLastCalledWith(expect.objectContaining({ entityId: 'x1', entityLabel: 'x1' }));
  });

  it('counts a value first used between its two queries', async () => {
    await owner();
    await withThings((t) => t.set(THING, 'x1', { Owner: ['Maria'] }));
    const overview = await inTenant(() => {
      const db = getTenantPrisma();
      const groupBy = (args: any) => (args.by.length === 1 ? Promise.resolve([]) : db.tagAssignment.groupBy(args));
      const racing = new Proxy(db, { get: (target: any, prop) => (prop === 'tagAssignment' ? { groupBy } : target[prop]) });
      return new TagsService(racing, [THINGS]).overview();
    });
    expect(overview.find((k) => k.name === 'Owner')!.values).toMatchObject([{ value: 'Maria', counts: { funnel: 0, [THING]: 1 } }]);
  });
});
