import { describe, expect, it, vi } from 'vitest';
import { withFollowedDomains } from './followed-url';
import { funnelUrlOf } from './funnel-url';

const domain = (host: string, isDefault = false, isPrimary = false) => ({ isDefault, domain: { id: host, host, isPrimary } });
const steps = [{ pageId: 'ty' }, { pageId: 'lp' }];
const db = (domains: ReturnType<typeof domain>[]) => ({
  page: { findMany: vi.fn(async () => [{ id: 'ty', type: 'THANKYOU', domains: [domain('ty.com', true)] }, { id: 'lp', type: 'CUSTOM', domains }]) },
});

describe('withFollowedDomains', () => {
  it("uses the first page's default, primary, then earliest domain", async () => {
    const url = async (domains: ReturnType<typeof domain>[]) => funnelUrlOf((await withFollowedDomains(db(domains), [{ steps, urlPath: 'sale', urlDomain: null }]))[0]);
    expect(await url([domain('a.com'), domain('b.com', false, true), domain('c.com', true)])).toEqual({ domainId: null, domain: 'c.com', path: 'sale' });
    expect((await url([domain('a.com'), domain('b.com', false, true)]))?.domain).toBe('b.com');
    expect((await url([domain('a.com'), domain('b.com')]))?.domain).toBe('a.com');
    expect(await url([])).toBeNull();
  });

  it('costs no query and changes nothing for fixed domains and funnels without a URL', async () => {
    const client = db([]);
    const rows = [{ steps, urlPath: 'sale', urlDomain: { id: 'd1', host: 'shop.com' } }, { steps, urlPath: null, urlDomain: null }];
    expect(await withFollowedDomains(client, rows)).toEqual(rows);
    expect(funnelUrlOf(rows[0])?.domainId).toBe('d1');
    expect(client.page.findMany).not.toHaveBeenCalled();
  });
});
