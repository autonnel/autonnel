export interface NextStepTarget {
  nextSlug: string | null;
  // Hosts of the next page in page-host order: primary first, then attach order.
  nextHosts: string[];
}

export function stepPath(slug: string): string {
  return slug.startsWith('/') ? slug : `/${slug}`;
}

export function nextStepHref(input: NextStepTarget & { requestHost: string }): string {
  const { nextSlug, nextHosts } = input;
  if (!nextSlug || nextHosts.length === 0) return '';
  const path = stepPath(nextSlug);
  if (nextHosts.includes(input.requestHost.toLowerCase())) return path;
  return `https://${nextHosts[0]}${path}`;
}
