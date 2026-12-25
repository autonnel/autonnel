import { makeFunnelDashboard } from "@/composition/make-funnel-dashboard";
import { z } from "zod";
import { makeAuthoring } from "@/composition/make-authoring";
import { authoringDepsFromLocals } from "@/composition/authoring-runtime";
import { makeSiteConfig } from "@/composition/make-site-config";
import { DomainConflictError, DomainNotFoundError, DomainReservedError, PrimaryDomainRemovalError } from "@/modules/site-config/application/manage-domains.service";
import { normalizeHost, type Domain } from "@/modules/site-config/domain/domain";
import { toMaskedStorage } from "@/composition/domain-dto";
import {
  DomainSettingsInputError,
  getDomainEmailTransport,
  saveDomainEmailTransport,
  saveDomainStorage,
  sendDomainTestEmail,
} from "@/composition/domain-settings";
import { getProviderByDbKey } from "@/lib/adapters/payment/registry";
import { PaymentBindingError, listDomainBindings, setDomainBinding } from "@/lib/payments/accounts";
import { McpNotFoundError, McpRequestError } from "../tool-errors";
import type { AnyMcpToolDefinition } from "../tool-definition";

function toDto(d: Domain) {
  return { id: d.id, domain: d.host, isPrimary: d.isPrimary };
}

function parseHost(raw: string): string {
  try {
    return normalizeHost(raw);
  } catch {
    throw new McpRequestError(`Invalid domain: ${raw}. Pass a bare hostname such as shop.example.com, without scheme, port or path.`);
  }
}

export async function findDomain(key: string): Promise<Domain> {
  const host = key.trim().toLowerCase();
  const target = (await makeSiteConfig().domains.list()).find((d) => d.id === key || d.host === host);
  if (!target) throw new DomainNotFoundError(key);
  return target;
}

async function inputErrorsAsRequestErrors<T>(fn: () => Promise<T>): Promise<T> {
  try {
    return await fn();
  } catch (err) {
    if (err instanceof DomainSettingsInputError) throw new McpRequestError(err.message);
    throw err;
  }
}

async function settingsDto(d: Domain) {
  return {
    ...toDto(d),
    ...d.identity,
    staticSubdomain: d.staticSubdomain,
    storage: toMaskedStorage(d.storage),
    email: await getDomainEmailTransport(d.id),
    payment: await listDomainBindings(d.id),
  };
}

const domainKey = z.string().min(1).describe("Domain id or hostname.");
const nullableText = (max: number) => z.string().max(max).nullable().optional();

export function domainTools(): AnyMcpToolDefinition[] {
  return [
    {
      name: "list_domains",
      title: "List domains",
      description:
        "List the custom domains bound to this tenant with the number of pages attached to each (pageCount). A page is only served on the domains it is attached to. Each domain is a separate brand (its own store name, sender and custom code); the fallback default domain (isPrimary) is the brand for admin surfaces and unbound hosts.",
      requiredFeature: "SETTINGS_DOMAINS",
      writeAccess: false,
      inputSchema: z.object({}),
      async handler(_input, ctx) {
        const counts = new Map(
          (await makeAuthoring(authoringDepsFromLocals(ctx.locals)).pageDashboard.listDomains()).map((d) => [d.id, d.pageCount]),
        );
        const domains = (await makeSiteConfig().domains.list()).map((d) => ({
          ...toDto(d),
          pageCount: counts.get(d.id) ?? 0,
        }));
        return { domains, count: domains.length };
      },
    },
    {
      name: "add_domain",
      title: "Add domain",
      description:
        "Bind a custom domain to this tenant. Only records the host: DNS and TLS for it must already route to this instance. The first domain becomes the fallback default (isPrimary) automatically; isPrimary: true moves the fallback default to the new one. Fails if the host is already bound anywhere or is the admin host (ADMIN_DOMAIN).",
      requiredFeature: "SETTINGS_DOMAINS",
      writeAccess: true,
      inputSchema: z
        .object({
          domain: z.string().min(1),
          isPrimary: z.boolean().optional(),
        })
        .strict(),
      async handler(input) {
        const host = parseHost(input.domain);
        try {
          return toDto(await makeSiteConfig().domains.add({ host, isPrimary: input.isPrimary === true }));
        } catch (err) {
          if (err instanceof DomainReservedError || err instanceof DomainConflictError) throw new McpRequestError(err.message);
          throw err;
        }
      },
    },
    {
      name: "get_domain_settings",
      title: "Get domain settings",
      description:
        "Read one domain's brand and delivery settings: storeName, logoUrl, faviconUrl, fromEmail, fromName, replyTo, timeZone, noindex, staticSubdomain, storage (secretAccessKey masked), email (its sending provider; source is domain when it has its own, tenant when it falls back to the shared email config, none when mail cannot be sent; secrets masked) and payment (the payment accounts bound to it: provider, accountId, accountName, accountActive and the per-domain settings; credentials are never returned).",
      requiredFeature: "SETTINGS_DOMAINS",
      writeAccess: false,
      inputSchema: z.object({ domain: domainKey }).strict(),
      async handler(input) {
        return settingsDto(await findDomain(input.domain));
      },
    },
    {
      name: "update_domain",
      title: "Update domain",
      description:
        "Change a domain's brand: only the fields you pass change, null clears one. An empty storeName makes the hostname the store name on storefront, emails and card statements. logoUrl/faviconUrl must be https; upload the image with upload_media first and pass its url. fromEmail's domain must be verified with the sending provider or every email fails. timeZone is an IANA name. noindex: true asks search engines not to index this host, false lets them even when the site-wide noindex switch is on, null makes it follow that switch. isPrimary: true makes this the fallback default domain (the brand for admin mail and unbound hosts); false is not accepted.",
      requiredFeature: "SETTINGS_DOMAINS",
      writeAccess: true,
      inputSchema: z
        .object({
          domain: domainKey,
          storeName: nullableText(200),
          logoUrl: nullableText(2048),
          faviconUrl: nullableText(2048),
          fromEmail: nullableText(320),
          fromName: nullableText(200),
          replyTo: nullableText(320),
          timeZone: nullableText(64),
          noindex: z.boolean().nullable().optional(),
          isPrimary: z.literal(true).optional(),
        })
        .strict(),
      async handler(input) {
        const { domain, isPrimary, ...changes } = input;
        const target = await findDomain(domain);
        const { domains } = makeSiteConfig();
        let updated = target;
        if (Object.keys(changes).length > 0) {
          try {
            updated = await domains.updateIdentity(target.id, { ...target.identity, ...changes });
          } catch (err) {
            if (err instanceof DomainNotFoundError) throw err;
            throw new McpRequestError((err as Error).message);
          }
        }
        if (isPrimary && !updated.isPrimary) updated = await domains.setPrimary(target.id);
        return settingsDto(updated);
      },
    },
    {
      name: "set_domain_storage",
      title: "Set domain storage",
      description:
        "Set the S3-compatible bucket that this domain's uploads (logo, favicon, media) go to. storage replaces the whole config; null removes it so the domain uses the tenant-wide storage. Pass secretAccessKey as returned by get_domain_settings (masked, contains ****) to keep the stored secret. The config is verified with a real upload before it is saved. staticSubdomain sets the public host the files are served from (a label such as static, a hostname, or an https URL); omit it to keep the current one, null to clear it. Saving fails when there is no resulting public https URL.",
      requiredFeature: "SETTINGS_DOMAINS",
      writeAccess: true,
      inputSchema: z
        .object({
          domain: domainKey,
          staticSubdomain: z.string().max(255).nullable().optional(),
          storage: z
            .object({
              endpoint: z.string().min(1).max(2048),
              region: z.string().max(64).optional(),
              bucket: z.string().min(1).max(255),
              accessKeyId: z.string().min(1).max(255),
              secretAccessKey: z.string().min(1).max(1024),
              keyPrefix: z.string().max(255).optional(),
            })
            .strict()
            .nullable(),
        })
        .strict(),
      async handler(input) {
        const target = await findDomain(input.domain);
        const staticSubdomain = input.staticSubdomain === undefined ? target.staticSubdomain : input.staticSubdomain;
        return inputErrorsAsRequestErrors(async () =>
          settingsDto(await saveDomainStorage(target.id, { staticSubdomain, storage: input.storage })),
        );
      },
    },
    {
      name: "set_domain_email_provider",
      title: "Set domain email provider",
      description:
        "Choose how this domain's emails are sent. CLOUDFLARE without accountId uses the worker's send_email binding (no credentials); with accountId it uses the Cloudflare REST API and needs apiToken. RESEND needs apiKey. SES (Amazon SES v2) needs region (e.g. us-east-1), accessKeyId and secretAccessKey of an IAM user allowed ses:SendEmail; the from address or its domain must be a verified identity in that region, and a sandboxed SES account only delivers to verified recipients. Omit a secret to keep the stored one. provider null removes the domain's own provider, falling back to the tenant-wide email config. Verify with send_domain_test_email.",
      requiredFeature: "SETTINGS_DOMAINS",
      writeAccess: true,
      inputSchema: z
        .object({
          domain: domainKey,
          provider: z.enum(["CLOUDFLARE", "RESEND", "SES"]).nullable(),
          accountId: z.string().max(255).optional(),
          apiToken: z.string().max(1024).optional(),
          apiKey: z.string().max(1024).optional(),
          region: z.string().max(64).optional(),
          accessKeyId: z.string().max(255).optional(),
          secretAccessKey: z.string().max(1024).optional(),
        })
        .strict(),
      async handler(input) {
        const { domain, ...transport } = input;
        const target = await findDomain(domain);
        return inputErrorsAsRequestErrors(() => saveDomainEmailTransport(target.id, transport));
      },
    },
    {
      name: "set_domain_payment_account",
      title: "Set domain payment account",
      description:
        "Bind an existing payment account to this domain for one provider, or unbind it (accountId null). This only binds: payment accounts and their credentials are created and edited in the admin UI (the top-level Payment menu), never through this API. A domain with no bound account for a provider cannot check out with that provider. The account must belong to the same provider and be active. settings holds the provider's per-domain binding fields (non-secret); when one is required and missing the call fails with MISSING_FIELD and the field name, and any other key fails with UNKNOWN_FIELD and that key. Other failures are ACCOUNT_NOT_FOUND, PROVIDER_MISMATCH and ACCOUNT_INACTIVE. Returns the domain's resulting bindings in payment.",
      requiredFeature: "SETTINGS_PAYMENT",
      writeAccess: true,
      inputSchema: z
        .object({
          domain: domainKey,
          provider: z.string().min(1).max(64),
          accountId: z.string().min(1).max(255).nullable(),
          settings: z.record(z.string(), z.string()).optional(),
        })
        .strict(),
      async handler(input) {
        if (!getProviderByDbKey(input.provider)) throw new McpRequestError(`Unknown payment provider: ${input.provider}`);
        const target = await findDomain(input.domain);
        try {
          await setDomainBinding(
            target.id,
            input.provider,
            input.accountId === null ? null : { accountId: input.accountId, settings: input.settings ?? {} },
          );
        } catch (err) {
          if (err instanceof PaymentBindingError) {
            if (err.code === "DOMAIN_NOT_FOUND") throw new DomainNotFoundError(input.domain);
            throw new McpRequestError(err.message);
          }
          throw err;
        }
        return { ...toDto(target), payment: await listDomainBindings(target.id) };
      },
    },
    {
      name: "send_domain_test_email",
      title: "Send domain test email",
      description:
        "Send a test email to one address through this domain's sender and provider. A delivery failure is returned as { ok: false, error } rather than a tool error, carrying the provider's message.",
      requiredFeature: "SETTINGS_DOMAINS",
      writeAccess: true,
      inputSchema: z.object({ domain: domainKey, to: z.email() }).strict(),
      async handler(input) {
        return sendDomainTestEmail((await findDomain(input.domain)).id, input.to);
      },
    },
    {
      name: "remove_domain",
      title: "Remove domain",
      description:
        "Unbind a domain, by its id or hostname. Its page attachments and custom code are deleted and pages stop being served on that host; funnels whose own url is on it go back to their first page's address. The fallback default domain (isPrimary) cannot be removed while other domains exist: make another one the fallback default first.",
      requiredFeature: "SETTINGS_DOMAINS",
      writeAccess: true,
      inputSchema: z.object({ domain: z.string().min(1) }).strict(),
      async handler(input) {
        const target = await findDomain(input.domain);
        try {
          await makeSiteConfig().domains.remove(target.id);
        } catch (err) {
          if (err instanceof PrimaryDomainRemovalError) throw new McpRequestError(err.message);
          throw err;
        }
        return { deleted: true, id: target.id, domain: target.host };
      },
      async preview(input) {
        const target = await findDomain(input.domain).catch((err) => {
          if (err instanceof DomainNotFoundError) throw new McpNotFoundError(err.message);
          throw err;
        });
        const funnels = (await makeFunnelDashboard().funnels.list()).filter((f) => f.url?.domainId === target.id).map((f) => `"${f.name}"`);
        const lost = funnels.length > 0 ? ` Funnels losing their own URL: ${funnels.join(", ")}.` : "";
        return { changes: [], note: `Removes domain ${target.host}. Pages attached only to it stop being served.${lost}` };
      },
    },
  ];
}
