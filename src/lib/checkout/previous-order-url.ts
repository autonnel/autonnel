import { getBasePrisma } from '@/lib/db';
import { findTenantDomain } from '@/lib/branding/domain-identity';
import { withTenantWhere } from '@/lib/repositories/tenant-helpers';

function funnelIdOf(attribution: unknown): string | null {
  if (!attribution || typeof attribution !== 'object' || Array.isArray(attribution)) return null;
  const value = (attribution as Record<string, unknown>).funnelId;
  return typeof value === 'string' && value ? value : null;
}

function storefrontHostOf(attribution: unknown): string | null {
  if (!attribution || typeof attribution !== 'object' || Array.isArray(attribution)) return null;
  const value = (attribution as Record<string, unknown>).storefrontHost;
  return typeof value === 'string' && value ? value : null;
}

export async function resolvePreviousOrderUrl(saleRef: string, currentHost: string | null): Promise<string | null> {
  const prisma = getBasePrisma();
  const order = await prisma.order.findFirst({
    where: withTenantWhere({ saleRef }),
    select: { attribution: true },
  });
  const funnelId = order ? funnelIdOf(order.attribution) : null;
  if (!order || !funnelId) return null;

  const funnel = await prisma.funnel.findFirst({
    where: withTenantWhere({ id: funnelId }),
    select: { steps: true },
  });
  const stepPageIds = (Array.isArray(funnel?.steps) ? (funnel.steps as Array<{ pageId?: string }>) : [])
    .map((s) => s.pageId)
    .filter((id): id is string => typeof id === 'string');
  if (stepPageIds.length === 0) return null;

  const thankYouPages = await prisma.page.findMany({
    where: withTenantWhere({ id: { in: stepPageIds }, type: 'THANKYOU' as const }),
    select: { id: true },
  });
  const thankYouIds = new Set(thankYouPages.map((p) => p.id));
  const pageId = stepPageIds.find((id) => thankYouIds.has(id));
  if (!pageId) return null;

  const mounts = await prisma.pageDomain.findMany({
    where: withTenantWhere({ pageId }),
    select: { slug: true, domainId: true, isDefault: true, domain: { select: { host: true } } },
  });
  if (mounts.length === 0) return null;

  const [current, storefront] = await Promise.all([
    findTenantDomain(currentHost),
    findTenantDomain(storefrontHostOf(order.attribution)),
  ]);
  const mount =
    (current && mounts.find((m) => m.domainId === current.id)) ||
    (storefront && mounts.find((m) => m.domainId === storefront.id)) ||
    mounts.find((m) => m.isDefault);
  if (!mount) return null;

  const slug = mount.slug.replace(/^\/+/, '');
  return `https://${mount.domain.host}/${slug}?orderId=${encodeURIComponent(saleRef)}`;
}
