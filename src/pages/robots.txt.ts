import type { APIRoute } from 'astro';
import { isAdminHost } from '@/lib/runtime/admin-host';
import { isNoindexHost } from '@/lib/seo/noindex';
import { buildAdminRobotsTxt, buildRobotsTxt } from '@/lib/seo/robots';
import { readDomainFileText } from '@/lib/storefront/domain-files';

export const prerender = false;

// noindex always wins over a domain's own robots.txt, so the switch can never be undone by a file.
async function robotsFor(host: string | null): Promise<string> {
  if (isAdminHost(host)) return buildAdminRobotsTxt();
  if (await isNoindexHost(host)) return buildRobotsTxt(true);
  return (await readDomainFileText(host, '/robots.txt').catch(() => null)) ?? buildRobotsTxt(false);
}

export const GET: APIRoute = async ({ request }) => {
  const host = request.headers.get('host');
  const body = await robotsFor(host);

  return new Response(body, {
    status: 200,
    headers: {
      'content-type': 'text/plain; charset=utf-8',
      'cache-control': 'public, max-age=300',
    },
  });
};
