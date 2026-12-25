import { entryPageIdOf } from "@/lib/funnel-step-order";

export interface DomainRef {
  id: string;
  host: string;
  isPrimary: boolean;
  isDefault: boolean;
  attachedAt: Date;
}

export interface CoveragePage {
  id: string;
  name: string;
  type: string;
  domains: DomainRef[];
}

export interface PostCheckoutCoverageViolation {
  stepName: string;
  checkoutName: string;
  missing: string[];
}

const POST_CHECKOUT_TYPES = new Set(["UPSELL", "THANKYOU", "ERROR"]);

function byAttachOrder(domains: DomainRef[]): DomainRef[] {
  return [...domains].sort(
    (x, y) => x.attachedAt.getTime() - y.attachedAt.getTime() || (x.id < y.id ? -1 : x.id > y.id ? 1 : 0),
  );
}

export function pickPageHost(domains: DomainRef[]): string | null {
  if (domains.length === 0) return null;
  const preferred = domains.find((d) => d.isDefault) ?? domains.find((d) => d.isPrimary);
  return (preferred ?? byAttachOrder(domains)[0]).host;
}

export function chooseDefaultDomainId(input: {
  currentDefaultId: string | null;
  attached: DomainRef[];
}): string | null {
  const { currentDefaultId, attached } = input;
  if (attached.length === 0) return null;
  const current = attached.find((d) => d.id === currentDefaultId);
  if (current) return current.id;
  const primary = attached.find((d) => d.isPrimary);
  return (primary ?? byAttachOrder(attached)[0]).id;
}

export function missingHosts(required: DomainRef[], actual: DomainRef[]): string[] {
  const have = new Set(actual.map((d) => d.id));
  return required.filter((d) => !have.has(d.id)).map((d) => d.host);
}

export function findPostCheckoutCoverageViolation(
  pages: CoveragePage[],
): PostCheckoutCoverageViolation | null {
  const checkouts = pages.filter((p) => p.type === "CHECKOUT");
  for (const step of pages) {
    if (!POST_CHECKOUT_TYPES.has(step.type)) continue;
    for (const checkout of checkouts) {
      const missing = missingHosts(checkout.domains, step.domains);
      if (missing.length > 0) {
        return { stepName: step.name, checkoutName: checkout.name, missing };
      }
    }
  }
  return null;
}

export function postCheckoutCoverageMessage(v: PostCheckoutCoverageViolation): string {
  return `Step "${v.stepName}" must be on every domain of checkout "${v.checkoutName}"; missing: ${v.missing.join(", ")}`;
}

// The steps after payment must share the host the checkout was opened on, so a checkout that opens
// the funnel has to be attached to the funnel URL's domain. `pages` are in funnel step order.
export function checkoutEntryOffDomain(pages: CoveragePage[], urlDomainId: string): CoveragePage | null {
  const entryId = entryPageIdOf(pages.map((p) => ({ pageId: p.id })), new Map(pages.map((p) => [p.id, p.type])));
  const entry = pages.find((p) => p.id === entryId);
  if (!entry || entry.type !== "CHECKOUT") return null;
  return entry.domains.some((d) => d.id === urlDomainId) ? null : entry;
}

export function checkoutEntryMessage(checkoutName: string, host: string): string {
  return `The funnel URL is on ${host}, and checkout "${checkoutName}" opens the funnel, so it must be attached to ${host}`;
}
