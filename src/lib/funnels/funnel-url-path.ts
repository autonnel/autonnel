import { PAGE_SLUG_MAX } from '@/contracts/pages';
import { isPublicStorefrontPath } from '@/lib/runtime/admin-host';
import { isFileShapedPath } from '@/modules/site-config/domain/domain-file';

const SEGMENT = /^[A-Za-z0-9._~-]+$/;

export class FunnelUrlError extends Error {
  constructor(
    readonly status: 400 | 409,
    message: string,
  ) {
    super(message);
    this.name = 'FunnelUrlError';
  }
}

export function normalizeFunnelUrlPath(raw: string): string {
  const fail = (message: string): never => {
    throw new FunnelUrlError(400, message);
  };
  const path = raw.trim().replace(/^\/+|\/+$/g, '');
  if (!path) fail('Funnel URL path is required');
  if (path.length > PAGE_SLUG_MAX) fail(`Funnel URL path must be at most ${PAGE_SLUG_MAX} characters`);
  for (const segment of path.split('/')) {
    if (segment === '.' || segment === '..' || !SEGMENT.test(segment)) {
      fail('Funnel URL path may only contain letters, digits, ".", "_", "~", "-" and "/"');
    }
  }
  if (isFileShapedPath(`/${path}`)) fail('Funnel URL path must not end with a file extension or start with .well-known/');
  if (isPublicStorefrontPath(`/${path}`) || isPublicStorefrontPath(`/${path}/`) || `/${path}/`.startsWith('/api/')) {
    fail(`/${path} is used by the system and cannot be a funnel URL`);
  }
  return path;
}
