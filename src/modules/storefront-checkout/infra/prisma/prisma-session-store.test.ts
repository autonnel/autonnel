import { describe, it, expect, vi } from 'vitest';
import { Money } from '@/modules/shared-kernel/money';
import { ExternalRef } from '@/modules/shared-kernel/external-ref';
import { FunnelSession } from '../../domain/funnel-session';
import { AttributionSnapshot } from '../../domain/value-objects/attribution-snapshot';
import { FunnelSnapshotRef, StepSlug } from '../../domain/value-objects/funnel-snapshot-ref';
import { OfferLineItem } from '../../domain/value-objects/offer-line-item';
import { PriceSnapshot } from '../../domain/value-objects/price-snapshot';
import { PrismaSessionStore } from './prisma-session-store';
import { fakeCheckoutSessionDb } from './prisma-session-store.fixtures';

const NOW = new Date('2026-12-05T10:58:48Z');
const MARKET = { countryCode: 'US', currencyCode: 'USD' };

function session(id = 'sess_1') {
  return FunnelSession.start({
    sessionId: id, tenantId: 'default', snapshotRef: FunnelSnapshotRef.of('fn_1', 1),
    stepSlugs: [StepSlug.of('checkout')], attribution: AttributionSnapshot.empty(id), entryStep: StepSlug.of('checkout'),
    market: MARKET,
  });
}

function line(variant: string) {
  return OfferLineItem.create({
    variantExternalId: ExternalRef.of(variant),
    title: 'Widget',
    quantity: 1,
    unitPrice: PriceSnapshot.create(Money.of(8700, 'USD'), NOW),
  });
}

function store(db: ReturnType<typeof fakeCheckoutSessionDb>['db'], extra: Partial<ConstructorParameters<typeof PrismaSessionStore>[0]> = {}) {
  return new PrismaSessionStore({ db, tenantId: 'default', cookieSecret: 's3cr3t', fallbackMarket: MARKET, clock: () => NOW, ...extra });
}

describe('PrismaSessionStore', () => {
  it('returns the cart written by the previous request', async () => {
    const { db } = fakeCheckoutSessionDb();
    const sessions = store(db);
    await sessions.store(session(), 3600);

    const forCart = await sessions.load('sess_1');
    forCart!.addLine(line('gid://v/1'));
    await sessions.store(forCart!, 3600);

    const forSubmit = await sessions.load('sess_1');
    expect(forSubmit?.cart.lines.map((l) => l.variantExternalId.toString())).toEqual(['gid://v/1']);
  });

  it('sets the expiry from the TTL and treats an expired row as missing', async () => {
    const { db, rows } = fakeCheckoutSessionDb();
    await store(db).store(session(), 3600);
    expect(rows.get('sess_1')?.expiresAt).toEqual(new Date(NOW.getTime() + 3600_000));

    const later = store(db, { clock: () => new Date(NOW.getTime() + 3600_000) });
    expect(await later.load('sess_1')).toBeNull();
  });

  it('does not read or overwrite another tenant\'s session', async () => {
    const { db } = fakeCheckoutSessionDb();
    await store(db).store(session(), 3600);
    const other = store(db, { tenantId: 'other' });
    expect(await other.load('sess_1')).toBeNull();
    await expect(other.store(session(), 3600)).rejects.toThrow();
    expect(await store(db).load('sess_1')).not.toBeNull();
  });

  it('falls back to the legacy store only when the row is missing', async () => {
    const { db } = fakeCheckoutSessionDb();
    const legacySession = session('sess_kv');
    legacySession.addLine(line('gid://v/kv'));
    const legacy = { load: vi.fn(async (id: string) => (id === 'sess_kv' ? legacySession : null)) };
    const sessions = store(db, { legacy });

    const fromKv = await sessions.load('sess_kv');
    expect(fromKv?.cart.lines).toHaveLength(1);

    await sessions.store(fromKv!, 3600);
    legacy.load.mockClear();
    expect((await sessions.load('sess_kv'))?.cart.lines).toHaveLength(1);
    expect(legacy.load).not.toHaveBeenCalled();
  });

  it('round-trips a signed cookie value', async () => {
    const sessions = store(fakeCheckoutSessionDb().db);
    const cookie = await sessions.signCookieValue('sess_1');
    expect(await sessions.verifyCookieValue(cookie)).toBe('sess_1');
    expect(await sessions.verifyCookieValue('sess_1.bad')).toBeNull();
  });
});
