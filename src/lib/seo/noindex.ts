import { getSiteNoindex } from '@/lib/config/keys';
import { findTenantDomain } from '@/lib/branding/domain-identity';

// A domain's own flag wins; domains without one, and unbound hosts, follow the deployment-wide switch.
export async function isNoindexHost(host: string | null | undefined): Promise<boolean> {
  const domain = await findTenantDomain(host).catch(() => null);
  if (typeof domain?.noindex === 'boolean') return domain.noindex;
  return getSiteNoindex().catch(() => false);
}
