import { describe, it, expect, vi, beforeEach } from 'vitest';

const h = vi.hoisted(() => ({ admin: false, noindex: false, file: null as string | null }));

vi.mock('@/lib/runtime/admin-host', () => ({ isAdminHost: () => h.admin }));
vi.mock('@/lib/seo/noindex', () => ({ isNoindexHost: async () => h.noindex }));
vi.mock('@/lib/storefront/domain-files', () => ({ readDomainFileText: async () => h.file }));

import { GET } from '@/pages/robots.txt';

const call = () =>
  GET({ request: new Request('https://shop.com/robots.txt', { headers: { host: 'shop.com' } }) } as never) as Promise<Response>;

beforeEach(() => {
  h.admin = false;
  h.noindex = false;
  h.file = null;
});

describe('GET /robots.txt', () => {
  it('serves the domain file when noindex is off', async () => {
    h.file = 'User-agent: *\nAllow: /\nSitemap: https://shop.com/sitemap.xml\n';
    expect(await (await call()).text()).toBe(h.file);
  });

  it('ignores the domain file while noindex is on', async () => {
    h.file = 'User-agent: *\nAllow: /\n';
    h.noindex = true;
    expect(await (await call()).text()).toBe('User-agent: *\nDisallow: /\n');
  });

  it('falls back to the generated file without a domain file', async () => {
    expect(await (await call()).text()).toBe('User-agent: *\nDisallow: /api/\nAllow: /\n');
  });

  it('keeps the admin host closed', async () => {
    h.admin = true;
    h.file = 'User-agent: *\nAllow: /\n';
    expect(await (await call()).text()).toBe('User-agent: *\nDisallow: /\n');
  });
});
