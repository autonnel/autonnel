// A checkout page that is not a step of any funnel still sells: its buyer continues to the first
// published thank-you page (oldest first) on the same domain. One rule for the checkout session and
// the post-payment redirect, so both always agree on the target.

const CHECKOUT_TYPES = ['CHECKOUT', 'checkout'];
const THANKYOU_TYPES = ['THANKYOU', 'thankyou'];

type Db = {
  page: { findFirst: (args: any) => Promise<any> };
  pageDomain: { findFirst: (args: any) => Promise<any>; findMany: (args: any) => Promise<any[]> };
  funnel: { findMany: (args: any) => Promise<Array<{ steps: unknown }>> };
};

export interface DomainThankYou {
  pageId: string;
  slug: string;
}

export async function isFunnelStep(db: Db, pageId: string): Promise<boolean> {
  const funnels = await db.funnel.findMany({ select: { steps: true } });
  return funnels.some((f) => Array.isArray(f.steps) && f.steps.some((s) => (s as { pageId?: unknown } | null)?.pageId === pageId));
}

export function isCheckoutType(type: unknown): boolean {
  return typeof type === 'string' && CHECKOUT_TYPES.includes(type);
}

export async function firstThankYouOnDomains(db: Db, domainIds: string[]): Promise<DomainThankYou | null> {
  if (domainIds.length === 0) return null;
  const row = await db.pageDomain.findFirst({
    where: { domainId: { in: domainIds }, page: { status: 'PUBLISHED', type: { in: THANKYOU_TYPES } } },
    orderBy: [{ page: { createdAt: 'asc' } }, { createdAt: 'asc' }],
    select: { pageId: true, slug: true, page: { select: { slug: true } } },
  });
  if (!row) return null;
  return { pageId: row.pageId, slug: row.slug || row.page.slug };
}

// The published checkout page served at `slug` on the domain, when it is not part of any funnel.
export async function standaloneCheckoutPage(
  db: Db,
  domainId: string,
  slug: string,
): Promise<{ id: string; publishedData: unknown } | null> {
  const page = await db.page.findFirst({
    where: { status: 'PUBLISHED', type: { in: CHECKOUT_TYPES }, domains: { some: { domainId, slug } } },
    select: { id: true, publishedData: true },
  });
  if (!page || (await isFunnelStep(db, page.id))) return null;
  return page;
}
