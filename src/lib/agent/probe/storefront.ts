import { requestHost } from '@/lib/branding/domain-identity';
import { readProbeSecret } from './secret';
import { PROBE_HEADER, verifyProbe, type ProbeSide } from './signature';

// Middleware rewrites storefront hosts' bare slugs to /storefront/<slug>; probes sign the public path.
export function customerPath(url: URL): string {
  return url.pathname.replace(/^\/storefront(?=\/|$)/, '') || '/';
}

// Anything short of a valid signature is an ordinary visit, never an error.
export async function readStorefrontProbe(request: Request, url: URL): Promise<{ side: ProbeSide } | null> {
  const header = request.headers.get(PROBE_HEADER);
  if (!header) return null;
  try {
    return await verifyProbe({ header, secret: await readProbeSecret(), host: requestHost(request), path: customerPath(url) });
  } catch {
    return null;
  }
}
