import { describe, it, expect, vi, beforeEach } from "vitest";
import { Domain } from "@/modules/site-config/domain/domain";
import { DomainNotFoundError } from "@/modules/site-config/application/manage-domains.service";
import { McpRequestError } from "../tool-errors";
import { DomainSettingsInputError } from "@/composition/domain-settings";

const state = vi.hoisted(() => ({
  domains: { list: vi.fn(), add: vi.fn(), remove: vi.fn(), updateIdentity: vi.fn(), setPrimary: vi.fn() },
}));

const settings = vi.hoisted(() => ({
  getDomainEmailTransport: vi.fn(),
  saveDomainEmailTransport: vi.fn(),
  saveDomainStorage: vi.fn(),
  sendDomainTestEmail: vi.fn(),
}));
vi.mock("@/composition/domain-settings", async () => {
  const actual = await vi.importActual<typeof import("@/composition/domain-settings")>("@/composition/domain-settings");
  return { ...settings, DomainSettingsInputError: actual.DomainSettingsInputError };
});

const payments = vi.hoisted(() => ({ listDomainBindings: vi.fn(), setDomainBinding: vi.fn() }));
vi.mock("@/lib/payments/accounts", async () => {
  const actual = await vi.importActual<typeof import("@/lib/payments/accounts")>("@/lib/payments/accounts");
  return { ...actual, ...payments };
});

vi.mock("@/lib/adapters/payment/registry", () => ({
  getProviderByDbKey: (key: string) => (key === "STRIPE" ? { dbProvider: "STRIPE" } : undefined),
  registerPaymentProvider: () => {},
}));

const authoring = vi.hoisted(() => ({ listDomains: vi.fn() }));
vi.mock("@/composition/make-authoring", () => ({ makeAuthoring: () => ({ pageDashboard: authoring }) }));
vi.mock("@/composition/authoring-runtime", () => ({ authoringDepsFromLocals: () => ({}) }));

vi.mock("@/composition/make-site-config", () => ({
  makeSiteConfig: () => ({ domains: state.domains }),
}));

const funnels = vi.hoisted(() => ({ list: vi.fn() }));
vi.mock("@/composition/make-funnel-dashboard", () => ({ makeFunnelDashboard: () => ({ funnels }) }));

import { domainTools } from "./domains";

const ctx = { locals: {} };
const byName = (name: string) => domainTools().find((t) => t.name === name)!;
const row = (id: string, host: string, isPrimary = false) =>
  Domain.rehydrate({ id, tenantId: "default", host, isPrimary });

beforeEach(() => vi.clearAllMocks());

describe("domainTools descriptors", () => {
  it("requires SETTINGS_DOMAINS (SETTINGS_PAYMENT for binding) and marks add/remove as writes", () => {
    expect(domainTools().filter((t) => t.requiredFeature !== "SETTINGS_DOMAINS").map((t) => t.name)).toEqual(["set_domain_payment_account"]);
    expect(byName("set_domain_payment_account").requiredFeature).toBe("SETTINGS_PAYMENT");
    expect(domainTools().filter((t) => t.writeAccess).map((t) => t.name).sort()).toEqual([
      "add_domain",
      "remove_domain",
      "send_domain_test_email",
      "set_domain_email_provider",
      "set_domain_payment_account",
      "set_domain_storage",
      "update_domain",
    ]);
  });
});

describe("list_domains", () => {
  it("maps rows to { id, domain, isPrimary, pageCount }", async () => {
    state.domains.list.mockResolvedValue([row("d1", "a.example.com", true), row("d2", "b.example.com")]);
    authoring.listDomains.mockResolvedValue([{ id: "d1", host: "a.example.com", isPrimary: true, pageCount: 3 }]);
    expect(await byName("list_domains").handler({}, ctx)).toEqual({
      domains: [
        { id: "d1", domain: "a.example.com", isPrimary: true, pageCount: 3 },
        { id: "d2", domain: "b.example.com", isPrimary: false, pageCount: 0 },
      ],
      count: 2,
    });
  });
});

describe("add_domain", () => {
  it("normalizes the host before adding", async () => {
    state.domains.add.mockResolvedValue(row("d1", "shop.example.com", true));
    const out = await byName("add_domain").handler({ domain: " Shop.Example.com " }, ctx);
    expect(state.domains.add).toHaveBeenCalledWith({ host: "shop.example.com", isPrimary: false });
    expect(out).toEqual({ id: "d1", domain: "shop.example.com", isPrimary: true });
  });

  it("accepts a pasted URL as its hostname and rejects a non-host as a caller error", async () => {
    await byName("add_domain").handler({ domain: "https://Shop.example.com/landing" }, ctx);
    expect(state.domains.add).toHaveBeenCalledWith({ host: "shop.example.com", isPrimary: false });
    state.domains.add.mockClear();
    await expect(byName("add_domain").handler({ domain: "not a host" }, ctx)).rejects.toBeInstanceOf(McpRequestError);
    expect(state.domains.add).not.toHaveBeenCalled();
  });
});

describe("remove_domain", () => {
  beforeEach(() => state.domains.list.mockResolvedValue([row("d1", "a.example.com"), row("d2", "b.example.com")]));

  it("removes by id", async () => {
    expect(await byName("remove_domain").handler({ domain: "d2" }, ctx)).toEqual({
      deleted: true,
      id: "d2",
      domain: "b.example.com",
    });
    expect(state.domains.remove).toHaveBeenCalledWith("d2");
  });

  it("removes by hostname, case-insensitively", async () => {
    await byName("remove_domain").handler({ domain: "A.Example.com" }, ctx);
    expect(state.domains.remove).toHaveBeenCalledWith("d1");
  });

  it("throws DomainNotFoundError for an unknown domain", async () => {
    await expect(byName("remove_domain").handler({ domain: "c.example.com" }, ctx)).rejects.toBeInstanceOf(
      DomainNotFoundError,
    );
    expect(state.domains.remove).not.toHaveBeenCalled();
  });
});

describe("remove_domain preview", () => {
  beforeEach(() => state.domains.list.mockResolvedValue([row("d1", "a.example.com")]));

  it("names the funnels that lose their URL", async () => {
    funnels.list.mockResolvedValue([{ name: "Sale", url: { domainId: "d1" } }, { name: "Other", url: { domainId: "d2" } }, { name: "None", url: null }]);
    expect((await byName("remove_domain").preview!({ domain: "d1" }, ctx)).note).toMatch(/Funnels losing their own URL: "Sale"\.$/);
  });

  it("notes the host without removing", async () => {
    funnels.list.mockResolvedValue([]);
    expect(await byName("remove_domain").preview!({ domain: "A.example.com" }, ctx)).toEqual({
      changes: [],
      note: "Removes domain a.example.com. Pages attached only to it stop being served.",
    });
    expect(state.domains.remove).not.toHaveBeenCalled();
  });

  it("throws the handler's not-found message", async () => {
    const err = await byName("remove_domain").preview!({ domain: "zzz" }, ctx).catch((e) => e);
    expect(err).toBeInstanceOf(McpRequestError);
    expect(err.message).toBe("Domain not found: zzz");
  });
});

const identity = {
  storeName: "Shop A",
  logoUrl: "https://static.a.example.com/logo.png",
  faviconUrl: null,
  fromEmail: "hi@a.example.com",
  fromName: null,
  replyTo: null,
  timeZone: "UTC",
  noindex: false,
};
const transport = { source: "domain", provider: "RESEND", accountId: "", apiToken: "", apiKey: "re_1••••••••" };
const branded = (extra: Record<string, unknown> = {}) =>
  Domain.rehydrate({ id: "d1", tenantId: "default", host: "a.example.com", isPrimary: false, identity, ...extra });

describe("get_domain_settings", () => {
  it("returns brand, masked storage and the email provider", async () => {
    state.domains.list.mockResolvedValue([
      branded({
        staticSubdomain: "static",
        storage: { endpoint: "https://s3", region: "auto", bucket: "b", accessKeyId: "AK", secretAccessKey: "supersecretvalue1234" },
      }),
    ]);
    settings.getDomainEmailTransport.mockResolvedValue(transport);
    const out = (await byName("get_domain_settings").handler({ domain: "a.example.com" }, ctx)) as Record<string, any>;
    expect(out).toMatchObject({ id: "d1", domain: "a.example.com", ...identity, staticSubdomain: "static", email: transport });
    expect(out.storage.bucket).toBe("b");
    expect(out.storage.secretAccessKey).not.toBe("supersecretvalue1234");
    expect(out.storage.secretAccessKey).toContain("****");
    expect(settings.getDomainEmailTransport).toHaveBeenCalledWith("d1");
  });
});

describe("update_domain", () => {
  beforeEach(() => {
    state.domains.list.mockResolvedValue([branded()]);
    settings.getDomainEmailTransport.mockResolvedValue(transport);
    state.domains.updateIdentity.mockImplementation(async (_id, next) => branded({ identity: next }));
  });

  it("changes only the fields passed and clears a field given null", async () => {
    const out = (await byName("update_domain").handler({ domain: "d1", storeName: "Shop B", logoUrl: null }, ctx)) as Record<string, any>;
    expect(state.domains.updateIdentity).toHaveBeenCalledWith("d1", { ...identity, storeName: "Shop B", logoUrl: null });
    expect(out).toMatchObject({ storeName: "Shop B", logoUrl: null, fromEmail: "hi@a.example.com", timeZone: "UTC" });
    expect(state.domains.setPrimary).not.toHaveBeenCalled();
  });

  it("only promotes to primary when isPrimary is the sole change", async () => {
    state.domains.setPrimary.mockResolvedValue(branded({ isPrimary: true }));
    const out = (await byName("update_domain").handler({ domain: "d1", isPrimary: true }, ctx)) as Record<string, any>;
    expect(state.domains.updateIdentity).not.toHaveBeenCalled();
    expect(state.domains.setPrimary).toHaveBeenCalledWith("d1");
    expect(out.isPrimary).toBe(true);
  });

  it("surfaces identity validation failures as caller errors", async () => {
    state.domains.updateIdentity.mockRejectedValue(new Error("Logo URL must start with https://"));
    await expect(byName("update_domain").handler({ domain: "d1", logoUrl: "http://x/logo.png" }, ctx)).rejects.toThrow(
      new McpRequestError("Logo URL must start with https://"),
    );
  });

  it("rejects isPrimary: false at the schema", () => {
    expect(byName("update_domain").inputSchema.safeParse({ domain: "d1", isPrimary: false }).success).toBe(false);
  });
});

describe("set_domain_storage", () => {
  const storage = { endpoint: "https://s3", bucket: "b", accessKeyId: "AK", secretAccessKey: "sk" };
  beforeEach(() => {
    state.domains.list.mockResolvedValue([branded({ staticSubdomain: "static" })]);
    settings.getDomainEmailTransport.mockResolvedValue(transport);
    settings.saveDomainStorage.mockImplementation(async (_id, v) => branded(v));
  });

  it("keeps the current staticSubdomain when it is omitted", async () => {
    await byName("set_domain_storage").handler({ domain: "a.example.com", storage }, ctx);
    expect(settings.saveDomainStorage).toHaveBeenCalledWith("d1", { staticSubdomain: "static", storage });
  });

  it("clears staticSubdomain and storage when both are null", async () => {
    await byName("set_domain_storage").handler({ domain: "d1", staticSubdomain: null, storage: null }, ctx);
    expect(settings.saveDomainStorage).toHaveBeenCalledWith("d1", { staticSubdomain: null, storage: null });
  });

  it("maps validation and verification failures to caller errors", async () => {
    settings.saveDomainStorage.mockRejectedValue(new DomainSettingsInputError("S3 upload failed"));
    await expect(byName("set_domain_storage").handler({ domain: "d1", storage }, ctx)).rejects.toThrow(
      new McpRequestError("S3 upload failed"),
    );
  });

  it("requires storage to be passed explicitly", () => {
    expect(byName("set_domain_storage").inputSchema.safeParse({ domain: "d1" }).success).toBe(false);
  });
});

describe("set_domain_email_provider", () => {
  beforeEach(() => state.domains.list.mockResolvedValue([branded()]));

  it("saves the transport for the resolved domain id", async () => {
    settings.saveDomainEmailTransport.mockResolvedValue(transport);
    expect(await byName("set_domain_email_provider").handler({ domain: "a.example.com", provider: "RESEND", apiKey: "re_new" }, ctx)).toEqual(transport);
    expect(settings.saveDomainEmailTransport).toHaveBeenCalledWith("d1", { provider: "RESEND", apiKey: "re_new" });
  });

  it("maps missing credentials to a caller error", async () => {
    settings.saveDomainEmailTransport.mockRejectedValue(new DomainSettingsInputError("Resend requires an API key"));
    await expect(byName("set_domain_email_provider").handler({ domain: "d1", provider: "RESEND" }, ctx)).rejects.toBeInstanceOf(McpRequestError);
  });
});

describe("send_domain_test_email", () => {
  it("returns the delivery result for the resolved domain", async () => {
    state.domains.list.mockResolvedValue([branded()]);
    settings.sendDomainTestEmail.mockResolvedValue({ ok: false, error: "E_SENDER_NOT_VERIFIED" });
    expect(await byName("send_domain_test_email").handler({ domain: "a.example.com", to: "me@x.com" }, ctx)).toEqual({
      ok: false,
      error: "E_SENDER_NOT_VERIFIED",
    });
    expect(settings.sendDomainTestEmail).toHaveBeenCalledWith("d1", "me@x.com");
  });

  it("rejects a malformed recipient at the schema", () => {
    expect(byName("send_domain_test_email").inputSchema.safeParse({ domain: "d1", to: "nope" }).success).toBe(false);
  });
});

describe("payment bindings", () => {
  const binding = { provider: "STRIPE", accountId: "a1", accountName: "Main", accountActive: true, settings: { site: "x" } };

  it("get_domain_settings includes the bindings and no credentials", async () => {
    state.domains.list.mockResolvedValue([row("d1", "a.example.com", true)]);
    settings.getDomainEmailTransport.mockResolvedValue({ source: "none" });
    payments.listDomainBindings.mockResolvedValue([binding]);
    const out = (await byName("get_domain_settings").handler({ domain: "d1" }, ctx)) as { payment: unknown[] };
    expect(payments.listDomainBindings).toHaveBeenCalledWith("d1");
    expect(out.payment).toEqual([binding]);
    expect(JSON.stringify(out)).not.toMatch(/credential|secret/i);
  });

  it("binds an account and returns the refreshed bindings", async () => {
    state.domains.list.mockResolvedValue([row("d1", "a.example.com")]);
    payments.listDomainBindings.mockResolvedValue([binding]);
    const out = await byName("set_domain_payment_account").handler(
      { domain: "A.example.com", provider: "STRIPE", accountId: "a1", settings: { site: "x" } },
      ctx,
    );
    expect(payments.setDomainBinding).toHaveBeenCalledWith("d1", "STRIPE", { accountId: "a1", settings: { site: "x" } });
    expect(out).toEqual({ id: "d1", domain: "a.example.com", isPrimary: false, payment: [binding] });
  });

  it("unbinds with accountId null", async () => {
    state.domains.list.mockResolvedValue([row("d1", "a.example.com")]);
    payments.listDomainBindings.mockResolvedValue([]);
    await byName("set_domain_payment_account").handler({ domain: "d1", provider: "STRIPE", accountId: null }, ctx);
    expect(payments.setDomainBinding).toHaveBeenCalledWith("d1", "STRIPE", null);
  });

  it("maps binding errors to caller errors carrying the code and field", async () => {
    const { PaymentBindingError } = await import("@/lib/payments/accounts");
    state.domains.list.mockResolvedValue([row("d1", "a.example.com")]);
    payments.setDomainBinding.mockRejectedValueOnce(new PaymentBindingError("PROVIDER_MISMATCH"));
    const call = () => byName("set_domain_payment_account").handler({ domain: "d1", provider: "STRIPE", accountId: "a1" }, ctx);
    await expect(call()).rejects.toThrow(McpRequestError);
    payments.setDomainBinding.mockRejectedValueOnce(new PaymentBindingError("PROVIDER_MISMATCH"));
    await expect(call()).rejects.toThrow(/PROVIDER_MISMATCH/);
    payments.setDomainBinding.mockRejectedValueOnce(new PaymentBindingError("MISSING_FIELD", "site"));
    await expect(call()).rejects.toThrow(/MISSING_FIELD.*site/);
    payments.setDomainBinding.mockRejectedValueOnce(new PaymentBindingError("UNKNOWN_FIELD", "baseUrl"));
    await expect(call()).rejects.toThrow(/UNKNOWN_FIELD.*baseUrl/);
  });

  it("rejects an unknown provider", async () => {
    state.domains.list.mockResolvedValue([row("d1", "a.example.com")]);
    await expect(
      byName("set_domain_payment_account").handler({ domain: "d1", provider: "NOPE", accountId: null }, ctx),
    ).rejects.toBeInstanceOf(McpRequestError);
    expect(payments.setDomainBinding).not.toHaveBeenCalled();
  });
});
