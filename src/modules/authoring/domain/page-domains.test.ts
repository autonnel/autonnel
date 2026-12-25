import { describe, expect, it } from "vitest";
import {
  checkoutEntryOffDomain,
  chooseDefaultDomainId,
  findPostCheckoutCoverageViolation,
  missingHosts,
  pickPageHost,
  postCheckoutCoverageMessage,
  type CoveragePage,
  type DomainRef,
} from "./page-domains";

const d = (host: string, isPrimary = false, day = 1, isDefault = false): DomainRef => ({
  id: `id-${host}`,
  host,
  isPrimary,
  isDefault,
  attachedAt: new Date(2026, 0, day),
});
const a = d("a.com");
const b = d("b.com");
const c = d("c.com");
const page = (name: string, type: string, domains: DomainRef[]): CoveragePage => ({
  id: name,
  name,
  type,
  domains,
});

describe("chooseDefaultDomainId", () => {
  it("keeps the current default when still attached", () => {
    expect(chooseDefaultDomainId({ currentDefaultId: "id-b.com", attached: [d("a.com", true), d("b.com")] })).toBe("id-b.com");
  });
  it("falls to the primary when the current default is detached", () => {
    expect(chooseDefaultDomainId({ currentDefaultId: "id-x.com", attached: [d("a.com", false, 1), d("b.com", true, 5)] })).toBe("id-b.com");
  });
  it("falls to the earliest attached when there is no primary", () => {
    expect(chooseDefaultDomainId({ currentDefaultId: null, attached: [d("a.com", false, 5), d("b.com", false, 1)] })).toBe("id-b.com");
  });
  it("breaks an attach-time tie on id", () => {
    expect(chooseDefaultDomainId({ currentDefaultId: null, attached: [d("b.com", false, 1), d("a.com", false, 1)] })).toBe("id-a.com");
  });
  it("returns null with nothing attached", () => {
    expect(chooseDefaultDomainId({ currentDefaultId: "id-a.com", attached: [] })).toBeNull();
  });
});

describe("pickPageHost", () => {
  it("prefers the default domain over the primary", () => {
    expect(pickPageHost([d("a.com", true, 1), d("b.com", false, 5, true)])).toBe("b.com");
  });
  it("prefers primary even if attached later", () => {
    expect(pickPageHost([d("a.com", false, 1), d("b.com", true, 5)])).toBe("b.com");
  });
  it("falls back to earliest attached", () => {
    expect(pickPageHost([d("a.com", false, 5), d("b.com", false, 2)])).toBe("b.com");
  });
  it("returns null for none", () => {
    expect(pickPageHost([])).toBeNull();
  });
});

describe("missingHosts", () => {
  it("lists required hosts absent from actual", () => {
    expect(missingHosts([a, b], [b])).toEqual(["a.com"]);
  });
});

describe("findPostCheckoutCoverageViolation", () => {
  it("flags an upsell missing a checkout domain", () => {
    expect(
      findPostCheckoutCoverageViolation([
        page("Checkout", "CHECKOUT", [a, b]),
        page("Upsell", "UPSELL", [a]),
      ]),
    ).toEqual({ stepName: "Upsell", checkoutName: "Checkout", missing: ["b.com"] });
  });
  it("leaves landing pages free", () => {
    expect(
      findPostCheckoutCoverageViolation([
        page("Checkout", "CHECKOUT", [a]),
        page("Landing", "LANDING", [c]),
      ]),
    ).toBeNull();
  });
  it("allows supersets", () => {
    expect(
      findPostCheckoutCoverageViolation([
        page("Checkout", "CHECKOUT", [a, b]),
        page("Thanks", "THANKYOU", [a, b, c]),
      ]),
    ).toBeNull();
  });
  it("checks every checkout", () => {
    expect(
      findPostCheckoutCoverageViolation([
        page("C1", "CHECKOUT", [a]),
        page("C2", "CHECKOUT", [b]),
        page("Thanks", "THANKYOU", [a]),
      ]),
    ).toEqual({ stepName: "Thanks", checkoutName: "C2", missing: ["b.com"] });
  });
  it("checks ERROR like THANKYOU", () => {
    expect(
      findPostCheckoutCoverageViolation([
        page("Checkout", "CHECKOUT", [a]),
        page("Err", "ERROR", [b]),
      ]),
    ).toEqual({ stepName: "Err", checkoutName: "Checkout", missing: ["a.com"] });
  });
});

describe("postCheckoutCoverageMessage", () => {
  it("matches the copy", () => {
    expect(
      postCheckoutCoverageMessage({ stepName: "Upsell", checkoutName: "Checkout", missing: ["a.com", "b.com"] }),
    ).toBe('Step "Upsell" must be on every domain of checkout "Checkout"; missing: a.com, b.com');
  });
});

describe('checkoutEntryOffDomain', () => {
  const ref = (id: string) => ({ id, host: `${id}.com`, isPrimary: false, isDefault: false, attachedAt: new Date(0) });
  const page = (id: string, type: string, domains: string[]) => ({ id, name: id, type, domains: domains.map(ref) });

  it('names a checkout that opens the funnel and is not on the URL domain', () => {
    expect(checkoutEntryOffDomain([page('ty', 'THANKYOU', ['a']), page('co', 'CHECKOUT', ['a'])], 'b')?.id).toBe('co');
    expect(checkoutEntryOffDomain([page('co', 'CHECKOUT', ['a', 'b'])], 'b')).toBeNull();
  });

  it('does not apply when a landing page opens the funnel, or when nothing does', () => {
    expect(checkoutEntryOffDomain([page('co', 'CHECKOUT', ['a']), page('lp', 'CUSTOM', [])], 'b')).toBeNull();
    expect(checkoutEntryOffDomain([page('ty', 'THANKYOU', [])], 'b')).toBeNull();
  });
});
