// @vitest-environment node
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { getBasePrisma } from '@/lib/db';
import { runWithContext } from '@/lib/tenant/context';
import { makeTags } from '@/composition/make-tags';
import { migrateTags, syncRequiredOn } from './tags-migrate';

// LOCAL_DB=<connection string> npx vitest run <this file>.
const LOCAL_DB = process.env.LOCAL_DB;
const TENANT = 'tags-migrate-db-test';
const AT = new Date('2026-01-01T00:00:00Z');
const base = () => getBasePrisma() as any;
const inTenant = <T>(run: () => Promise<T>) => runWithContext({ tenantId: TENANT, principal: null }, run) as Promise<T>;
const where = { tenantId: TENANT };
const clear = async () => {
  for (const model of ['tagKey', 'orderTag', 'funnel', 'order']) await base()[model].deleteMany({ where });
};
const funnel = (id: string, tags: string[]) => base().funnel.create({ data: { id: `tm-${id}`, tenantId: TENANT, name: id, steps: [], tags } });
const held = (entity: 'funnel' | 'order', id: string) => inTenant(async () => (await makeTags().attributesOf(entity, [`tm-${id}`])).get(`tm-${id}`));

describe.skipIf(!LOCAL_DB)('tags:migrate on a real database', () => {
  beforeAll(() => { process.env.DATABASE_URL = LOCAL_DB; });
  beforeEach(async () => {
    await clear();
    await funnel('a', ['HY', 'b']);
    await funnel('b', ['hy']);
    await funnel('c', []);
    await base().order.create({
      data: { id: 'tm-o', tenantId: TENANT, orderNumber: '1', saleRef: 'tm-o', capturedTotal: 1, currencyCode: 'USD', customerEmail: 'a@b.c', lines: [], tags: ['test'], updatedAt: AT },
    });
    await base().orderTag.create({ data: { tenantId: TENANT, tag: 'unused', key: 'unused' } });
  });
  afterAll(clear);

  it('puts every old tag under the default key, with one spelling', async () => {
    expect(await migrateTags(TENANT)).toEqual({ values: 4, funnels: 2, orders: 1 });
    expect(await held('funnel', 'a')).toEqual({ name: ['HY', 'b'] });
    expect(Object.values((await held('funnel', 'b'))!)[0].map((v) => v.toLowerCase())).toEqual(['hy']);
    expect(await held('order', 'o')).toEqual({ name: ['test'] });
    const [key] = await inTenant(() => makeTags().overview());
    expect(key.values.map((v) => v.value.toLowerCase())).toEqual(['b', 'hy', 'test', 'unused']);
  });

  it('changes nothing on a second run and never touches orders.updatedAt', async () => {
    await migrateTags(TENANT);
    expect(await migrateTags(TENANT)).toEqual({ values: 0, funnels: 0, orders: 0 });
    expect((await base().order.findUnique({ where: { id: 'tm-o' } })).updatedAt).toEqual(AT);
  });

  it('leaves a value that was moved to another key where it is', async () => {
    await migrateTags(TENANT);
    await inTenant(async () => {
      const owner = await makeTags().createKey({ name: 'Owner', multi: false, requiredOn: [], appliesTo: ['funnel'] });
      const hy = (await makeTags().overview())[0].values.find((v) => v.value.toLowerCase() === 'hy')!;
      await makeTags().moveValues([hy.id], owner.id);
    });
    expect(await migrateTags(TENANT)).toEqual({ values: 0, funnels: 0, orders: 0 });
    expect(await held('funnel', 'a')).toEqual({ name: ['b'], Owner: ['HY'] });
  });

  it('picks up a tag the old worker added later', async () => {
    await migrateTags(TENANT);
    await base().funnel.update({ where: { id: 'tm-c' }, data: { tags: ['late'] } });
    expect(await migrateTags(TENANT)).toEqual({ values: 1, funnels: 1, orders: 0 });
    expect(await held('funnel', 'c')).toEqual({ name: ['late'] });
  });

  it('carries a required flag written by the 1.35 worker over to requiredOn', async () => {
    const make = (name: string, required: boolean, requiredOn: string[]) =>
      base().tagKey.create({ data: { tenantId: TENANT, name, normalized: name.toLowerCase(), appliesTo: ['funnel', 'order'], required, requiredOn } });
    const set = await make('Set', true, []);
    const cleared = await make('Cleared', false, ['funnel']);
    const kept = await make('Kept', false, []);
    expect(await syncRequiredOn()).toBe(2);
    const on = async (id: string) => (await base().tagKey.findUnique({ where: { id } })).requiredOn;
    expect([await on(set.id), await on(cleared.id), await on(kept.id)]).toEqual([['funnel'], [], []]);
    expect(await syncRequiredOn()).toBe(0);
  });
});
