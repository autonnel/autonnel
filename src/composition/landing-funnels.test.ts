import { execSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { Client } from 'pg';
import { queryLandingFunnelsByAdId } from './landing-funnels';

// Needs a real Postgres server, see plugin-read-port-ads.test.ts for AUTONNEL_TEST_PG_URL.
const serverUrl = process.env.AUTONNEL_TEST_PG_URL;
const META_ASN = 32934;
const HOME_ASN = 7922;

describe.skipIf(!serverUrl)('queryLandingFunnelsByAdId (Postgres)', () => {
  const dbName = `autonnel_test_${randomBytes(4).toString('hex')}`;
  let db: Client;
  let seq = 0;

  const onServer = async (sql: string) => {
    const c = new Client({ connectionString: `${serverUrl}/postgres` });
    await c.connect();
    await c.query(sql);
    await c.end();
  };

  beforeAll(async () => {
    await onServer(`CREATE DATABASE ${dbName}`);
    const url = `${serverUrl}/${dbName}`;
    execSync('npx prisma db push', { env: { ...process.env, DATABASE_URL: url }, stdio: 'pipe' });
    db = new Client({ connectionString: url });
    await db.connect();
  }, 60_000);

  afterAll(async () => {
    await db?.end();
    await onServer(`DROP DATABASE IF EXISTS ${dbName} WITH (FORCE)`);
  });

  const page = (id: string, slug: string, tenantId = 'tA') =>
    db.query(
      `INSERT INTO pages SELECT (jsonb_populate_record(NULL::pages, $1::jsonb)).*`,
      [JSON.stringify({ ...pageDefaults, id, tenantId, name: id, slug })],
    );
  const funnel = (id: string, pageIds: string[], tenantId = 'tA') =>
    db.query(
      `INSERT INTO funnels (id, "tenantId", name, steps, "updatedAt") VALUES ($1, $2, $1, $3::jsonb, now())`,
      [id, tenantId, JSON.stringify(pageIds.map((pageId) => ({ pageId, stepSlug: pageId })))],
    );
  let pageDefaults: Record<string, unknown> = {};

  async function views(count: number, v: { daysAgo?: number; ad: string; funnel: string; page: string; path: string; asn?: number | null; tenantId?: string }) {
    for (let i = 0; i < count; i++) {
      const n = ++seq;
      await db.query(
        `INSERT INTO user_activity_events (id, "tenantId", "visitorId", "funnelId", "pageId", kind, url, "occurredAt", asn)
         VALUES ($1, $2, $3, $4, $5, 'page_view', $6, now() - make_interval(days => $8), $7)`,
        [`e${n}`, v.tenantId ?? 'tA', `v${n}`, v.funnel, v.page, `https://shop.test${v.path}?ad_id=${v.ad}&fbclid=x`, v.asn === undefined ? HOME_ASN : v.asn, v.daysAgo ?? 0],
      );
    }
  }
  const landing = () =>
    queryLandingFunnelsByAdId(async (sql, ...params) => (await db.query(sql, params)).rows as never, 'tA');

  beforeEach(async () => {
    const cols = await db.query(
      `SELECT column_name, data_type, column_default FROM information_schema.columns WHERE table_name = 'pages' AND is_nullable = 'NO'`,
    );
    pageDefaults = Object.fromEntries(cols.rows.map((c) => [c.column_name, defaultFor(c)]));
    await db.query('TRUNCATE user_activity_events, funnels, pages CASCADE');
    await page('real', '/Mens-Vitality');
    await page('white', 'white');
    await funnel('fReal', ['real']);
    await funnel('fWhite', ['white']);
  });

  it('counts a swapped page for the funnel whose page the URL names', async () => {
    await views(6, { ad: 'a1', funnel: 'fWhite', page: 'white', path: '/mens-vitality/', asn: META_ASN });
    await views(3, { ad: 'a2', funnel: 'fWhite', page: 'white', path: '/mens-vitality' });
    expect(await landing()).toEqual(new Map([['a1', 'fReal'], ['a2', 'fReal']]));
  });

  it('ignores a swapped page when several funnels share the page in the URL', async () => {
    await funnel('fOther', ['real']);
    await views(6, { ad: 'a1', funnel: 'fWhite', page: 'white', path: '/mens-vitality' });
    await views(1, { ad: 'a1', funnel: 'fOther', page: 'real', path: '/mens-vitality' });
    await views(2, { ad: 'a2', funnel: 'fWhite', page: 'white', path: '/mens-vitality' });
    expect(await landing()).toEqual(new Map([['a1', 'fOther']]));
  });

  it('puts people before crawlers and still uses crawlers when nobody else came', async () => {
    await funnel('fOther', ['real']);
    await views(5, { ad: 'a1', funnel: 'fOther', page: 'real', path: '/mens-vitality', asn: META_ASN });
    await views(1, { ad: 'a1', funnel: 'fReal', page: 'real', path: '/mens-vitality' });
    await views(2, { ad: 'a2', funnel: 'fOther', page: 'real', path: '/mens-vitality', asn: META_ASN });
    expect(await landing()).toEqual(new Map([['a1', 'fReal'], ['a2', 'fOther']]));
  });

  it('keeps the recorded funnel for its own address, a real white page ad and events without an ASN', async () => {
    await views(1, { ad: 'a1', funnel: 'fReal', page: 'real', path: '/funnel-address-1' });
    await views(1, { ad: 'a2', funnel: 'fWhite', page: 'white', path: '/white' });
    await views(1, { ad: 'a3', funnel: 'fReal', page: 'real', path: '/mens-vitality', asn: null });
    expect(await landing()).toEqual(new Map([['a1', 'fReal'], ['a2', 'fWhite'], ['a3', 'fReal']]));
  });

  it('keeps visits to an old slug that another page took over', async () => {
    await page('renamed', 'new-slug');
    await funnel('fRenamed', ['renamed']);
    await views(3, { ad: 'a1', funnel: 'fRenamed', page: 'renamed', path: '/mens-vitality', daysAgo: 5 });
    await views(1, { ad: 'a2', funnel: 'fRenamed', page: 'renamed', path: '/new-slug', daysAgo: 1 });
    expect(await landing()).toEqual(new Map([['a1', 'fRenamed'], ['a2', 'fRenamed']]));
  });

  it('never reads another tenant', async () => {
    await funnel('fB', ['pB'], 'tB');
    await views(3, { ad: 'a1', funnel: 'fB', page: 'pB', path: '/x', tenantId: 'tB' });
    expect(await landing()).toEqual(new Map());
  });
});

function defaultFor(c: { data_type: string; column_default: string | null }): unknown {
  if (c.data_type.startsWith('timestamp')) return '2026-12-01T00:00:00Z';
  if (c.data_type === 'boolean') return false;
  if (c.data_type === 'integer') return 0;
  if (c.data_type === 'jsonb') return {};
  if (c.data_type === 'ARRAY') return [];
  return /^'([^']*)'/.exec(c.column_default ?? '')?.[1] ?? '';
}
