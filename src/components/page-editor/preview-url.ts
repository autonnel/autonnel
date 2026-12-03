export function buildPreviewUrl(slug: string, pageId: string): string {
  const path = slug === '/' ? '' : slug.replace(/^\//, '');
  return `/preview/${path}?pageId=${encodeURIComponent(pageId)}`;
}

export function buildStorefrontUrls(slug: string, hosts: string[]): string[] {
  const path = slug === '/' ? '/' : `/${slug.replace(/^\//, '')}`;
  return hosts.map((host) => `${host.includes('localhost') ? 'http' : 'https'}://${host}${path}`);
}
