import { describe, expect, it } from 'vitest';
import { aggregateIntegrations, paymentSetupStatus } from './overview-helpers';

const acc = (id: string, isActive: boolean, bound: string[]) => ({ id, isActive, boundDomains: bound.map((d) => ({ id: d })) });

describe('paymentSetupStatus', () => {
  it('is not configured when accounts exist but no domain is bound', () => {
    expect(paymentSetupStatus({ accounts: [acc('a', true, [])], domainIds: ['d1'] })).toEqual({
      configured: false,
      unboundDomainIds: ['d1'],
    });
  });

  it('ignores bindings to inactive accounts', () => {
    expect(paymentSetupStatus({ accounts: [acc('a', false, ['d1'])], domainIds: ['d1'] }).configured).toBe(false);
  });

  it('is configured once one domain has an active bound account and lists the rest', () => {
    expect(
      paymentSetupStatus({ accounts: [acc('a', true, ['d1']), acc('b', false, ['d2'])], domainIds: ['d1', 'd2', 'd3'] }),
    ).toEqual({ configured: true, unboundDomainIds: ['d2', 'd3'] });
  });
});

describe('aggregateIntegrations payment accounts', () => {
  it('flags an active account bound to no domain', () => {
    const items = aggregateIntegrations({
      adPlatforms: [],
      paymentConfigs: [
        { id: 'a', name: 'Main', provider: 'STRIPE', isActive: true, boundDomainCount: 0 },
        { id: 'b', name: 'Shop', provider: 'STRIPE', isActive: true, boundDomainCount: 2 },
      ],
      emailConfigs: [],
      sites: [],
    });
    expect(items.map((i) => [i.key, i.status, i.statusLabel])).toEqual([
      ['pay:a', 'warn', 'Not bound'],
      ['pay:b', 'ok', 'Connected'],
    ]);
  });
});
