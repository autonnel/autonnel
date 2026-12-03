import { describe, it, expect, vi } from 'vitest';
import { recordExternalConversion, type ExternalConversionDeps } from './plugin-external-conversions';
import { Money } from '../modules/shared-kernel/money';
import type { PluginExternalConversionInput } from '../lib/plugins/types';

const input: PluginExternalConversionInput = {
  source: 'net', externalId: 'T1', eventId: 'T1', visitorId: 'v1', funnelId: 'f1', pageId: 'p1',
  amountMinor: 2500, currencyCode: 'USD', occurredAt: '2026-11-17T10:00:00.000Z', status: 'approved', sendToAds: true,
};

function setup(adsResult: { enqueuedPostbacks: number; skipReason?: 'no-funnel' | 'unbound-funnel' | 'no-mapping' } = { enqueuedPostbacks: 1 }) {
  const rows: any[] = [];
  const recordConversion = vi.fn(async () => adsResult);
  const deps: ExternalConversionDeps = {
    db: {
      externalConversion: {
        createMany: async ({ data }) => {
          const fresh = data.filter((d) => !rows.some((r) => r.source === d.source && r.externalId === d.externalId));
          rows.push(...fresh.map((d) => ({ ...d })));
          return { count: fresh.length };
        },
        updateMany: async ({ where, data }) => {
          const hit = rows.filter((r) => r.source === where.source && r.externalId === where.externalId
            && (where.adsSentAt === undefined || (r.adsSentAt ?? null) === null));
          for (const r of hit) Object.assign(r, data);
          return { count: hit.length };
        },
      },
    },
    recordConversion,
  };
  return { rows, recordConversion, deps };
}

describe('recordExternalConversion', () => {
  it('creates the row and sends once', async () => {
    const { rows, recordConversion, deps } = setup();
    expect(await recordExternalConversion(input, deps)).toEqual({ created: true, enqueuedPostbacks: 1, adsSkipReason: null });
    expect(await recordExternalConversion(input, deps)).toEqual({ created: false, enqueuedPostbacks: 0, adsSkipReason: null });
    expect(rows).toHaveLength(1);
    expect(rows[0].adsSentAt).toBeInstanceOf(Date);
    expect(recordConversion).toHaveBeenCalledTimes(1);
  });

  it('updates status and amount on repeat without sending again', async () => {
    const { rows, recordConversion, deps } = setup();
    await recordExternalConversion(input, deps);
    await recordExternalConversion({ ...input, status: 'rejected', amountMinor: 0 }, deps);
    expect(rows[0]).toMatchObject({ status: 'rejected', amountMinor: 0 });
    expect(recordConversion).toHaveBeenCalledTimes(1);
  });

  it('recordConversion throws once, retry sends', async () => {
    const { rows, recordConversion, deps } = setup();
    recordConversion.mockRejectedValueOnce(new Error('boom'));
    await expect(recordExternalConversion(input, deps)).rejects.toThrow('boom');
    expect(rows).toHaveLength(1);
    expect(rows[0].adsSentAt).toBeNull();
    expect(await recordExternalConversion(input, deps)).toEqual({ created: false, enqueuedPostbacks: 1, adsSkipReason: null });
    expect(recordConversion).toHaveBeenCalledTimes(2);
    expect(rows[0].adsSentAt).toBeInstanceOf(Date);
  });

  it('pending then approved sends exactly once on the approved call', async () => {
    const { recordConversion, deps } = setup();
    await recordExternalConversion({ ...input, status: 'pending' }, deps);
    expect(recordConversion).not.toHaveBeenCalled();
    expect(await recordExternalConversion(input, deps)).toEqual({ created: false, enqueuedPostbacks: 1, adsSkipReason: null });
    await recordExternalConversion(input, deps);
    expect(recordConversion).toHaveBeenCalledTimes(1);
  });

  it('clears a disabled skip reason once the conversion is sent', async () => {
    const { rows, recordConversion, deps } = setup();
    await recordExternalConversion({ ...input, sendToAds: false }, deps);
    expect(rows[0].adsSkipReason).toBe('disabled');
    expect(await recordExternalConversion(input, deps)).toEqual({ created: false, enqueuedPostbacks: 1, adsSkipReason: null });
    expect(recordConversion).toHaveBeenCalledTimes(1);
    expect(rows[0].adsSkipReason).toBeNull();
  });

  it('rejected never sends', async () => {
    const { rows, recordConversion, deps } = setup();
    await recordExternalConversion({ ...input, status: 'rejected' }, deps);
    await recordExternalConversion({ ...input, status: 'rejected' }, deps);
    expect(recordConversion).not.toHaveBeenCalled();
    expect(rows[0].adsSentAt ?? null).toBeNull();
  });

  it('stores no-mapping from ads', async () => {
    const { rows, deps } = setup({ enqueuedPostbacks: 0, skipReason: 'no-mapping' });
    expect((await recordExternalConversion(input, deps)).adsSkipReason).toBe('no-mapping');
    expect(rows[0].adsSkipReason).toBe('no-mapping');
  });

  it('sendToAds false records the row and adsSkipReason disabled', async () => {
    const { rows, recordConversion, deps } = setup();
    const res = await recordExternalConversion({ ...input, sendToAds: false }, deps);
    expect(res).toEqual({ created: true, enqueuedPostbacks: 0, adsSkipReason: 'disabled' });
    expect(rows[0].adsSkipReason).toBe('disabled');
    expect(recordConversion).not.toHaveBeenCalled();
  });

  it('stores skipReason from ads', async () => {
    const { rows, deps } = setup({ enqueuedPostbacks: 0, skipReason: 'unbound-funnel' });
    const res = await recordExternalConversion(input, deps);
    expect(res).toEqual({ created: true, enqueuedPostbacks: 0, adsSkipReason: 'unbound-funnel' });
    expect(rows[0].adsSkipReason).toBe('unbound-funnel');
  });

  it('is idempotent under concurrent calls', async () => {
    const { rows, recordConversion, deps } = setup();
    const results = await Promise.all([recordExternalConversion(input, deps), recordExternalConversion(input, deps)]);
    expect(results.filter((r) => r.created)).toHaveLength(1);
    expect(rows).toHaveLength(1);
    expect(recordConversion).toHaveBeenCalledTimes(1);
  });

  it('calls ads with the caller supplied event id and funnel binding required', async () => {
    const { recordConversion, deps } = setup();
    await recordExternalConversion(input, deps);
    expect(recordConversion).toHaveBeenCalledWith({
      trigger: 'Purchase', sessionId: 'v1', saleId: 'T1', funnelId: 'f1', consentLevel: 'UNKNOWN',
      eventIdOverride: 'T1', requireFunnelBinding: true, value: Money.of(2500, 'USD'),
      eventTimeMs: Date.parse('2026-11-17T10:00:00.000Z'),
    });
  });

  it.each([
    { externalId: '' }, { funnelId: ' ' }, { amountMinor: 1.5 }, { amountMinor: -1 }, { currencyCode: 'US' }, { occurredAt: 'nope' },
  ])('rejects invalid input %j', async (bad) => {
    const { rows, deps } = setup();
    await expect(recordExternalConversion({ ...input, ...bad }, deps)).rejects.toThrow('external conversion');
    expect(rows).toHaveLength(0);
  });
});
