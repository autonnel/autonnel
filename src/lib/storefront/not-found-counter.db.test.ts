// @vitest-environment node
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { getBasePrisma } from '@/lib/db';
import { runWithContext } from '@/lib/tenant/context';
import { countStorefrontNotFound, NOT_FOUND_BUCKET_CAP, OVERFLOW_PATH } from './not-found-counter';

// Runs the real SQL against a local database: LOCAL_DB=<connection string> pnpm vitest run <this file>.
const LOCAL_DB = process.env.LOCAL_DB;
const TENANT = 'nf-db-test';

async function hits(paths: string[]): Promise<void> {
  const tasks: Promise<unknown>[] = [];
  const locals = { cfContext: { waitUntil: (p: Promise<unknown>) => tasks.push(p) } };
  for (const path of paths) {
    const url = new URL(`https://shop.test/storefront${path}`);
    const request = new Request(url, { headers: { host: 'shop.test' } });
    runWithContext({ tenantId: TENANT, principal: null }, () =>
      countStorefrontNotFound(locals, { request, url, host: 'shop.test', untracked: false }),
    );
    await Promise.all(tasks.splice(0));
  }
}

const rows = () => (getBasePrisma() as any).storefrontNotFound.findMany({ where: { tenantId: TENANT } });
const clear = () => getBasePrisma().$executeRawUnsafe(`DELETE FROM "storefront_not_found" WHERE "tenantId" = $1`, TENANT);

describe.skipIf(!LOCAL_DB)('storefront_not_found on a real database', () => {
  beforeAll(async () => {
    process.env.DATABASE_URL = LOCAL_DB;
    await clear();
  });
  afterAll(clear);

  it('folds path variants into one row', async () => {
    await hits(['/Old-LP', '/old-lp/', '/old%2Dlp', '//old-lp']);
    const all = await rows();
    expect(all.map((r: any) => [r.path, r.hits])).toEqual([['/old-lp', 4]]);
    await clear();
  });

  it('caps new non-ad paths per host and hour but always writes ad hits', async () => {
    await hits(Array.from({ length: 300 }, (_, i) => `/random-${i}`));
    let all = await rows();
    expect(all.length).toBeLessThanOrEqual(NOT_FOUND_BUCKET_CAP + 1);
    const other = all.find((r: any) => r.path === OVERFLOW_PATH);
    expect(other.hits).toBe(300 - NOT_FOUND_BUCKET_CAP);

    await hits(['/random-0', '/deleted-lp?fbclid=abc']);
    all = await rows();
    expect(all.find((r: any) => r.path === '/random-0').hits).toBe(2);
    expect(all.find((r: any) => r.path === '/deleted-lp')).toMatchObject({ hits: 1, adHits: 1 });
    expect(all.find((r: any) => r.path === OVERFLOW_PATH).hits).toBe(300 - NOT_FOUND_BUCKET_CAP);
  }, 120_000);
});
