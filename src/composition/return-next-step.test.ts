import { describe, expect, it, vi } from 'vitest';
import { withServerNext } from './return-next-step';

const ctx = (nextSlug: string | null, nextHosts: string[]) => ({ nextSlug, nextHosts, funnelId: null, funnelPageType: 'CHECKOUT', stepIndex: 0 });

describe('withServerNext', () => {
  it('keeps the next step the browser sent', async () => {
    const lookup = vi.fn();
    expect(await withServerNext({ next: '/ty', pageId: 'co' }, 'shop.test', lookup)).toEqual({ next: '/ty', pageId: 'co' });
    expect(lookup).not.toHaveBeenCalled();
  });

  it('resolves the checkout page next step on this host when the browser had none', async () => {
    const lookup = vi.fn(async () => ctx('dziekujemy', ['shop.test']));
    expect(await withServerNext({ cancel: '/co', pageId: 'co' }, 'shop.test', lookup)).toEqual({ cancel: '/co', pageId: 'co', next: '/dziekujemy' });
    expect(lookup).toHaveBeenCalledWith('co', null);
  });

  it('leaves the fallback alone when the next page is not on this host or the lookup fails', async () => {
    expect((await withServerNext({ pageId: 'co' }, 'shop.test', async () => ctx('ty', ['other.test']))).next).toBeUndefined();
    expect((await withServerNext({ pageId: 'co' }, 'shop.test', async () => { throw new Error('db'); })).next).toBeUndefined();
    expect((await withServerNext({ cancel: '/co' }, 'shop.test', vi.fn())).next).toBeUndefined();
  });
});
