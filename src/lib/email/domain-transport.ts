import type { Domain } from '@prisma/client';
import { getBasePrisma } from '@/lib/db';
import { getConfig } from '@/lib/config/get-config';
import { withTenantWhere } from '@/lib/repositories/tenant-helpers';
import { isSesRegion } from '@/modules/messaging/infra/providers/ses.adapter';
import { findTenantDomain } from '@/lib/branding/domain-identity';
import { decryptCredentials, encryptCredentials } from '@/lib/services/credentials-crypto';
import type { DomainEmailProvider, DomainEmailTransportDto, DomainEmailTransportInput } from '@/contracts/site-config';

export const DOMAIN_EMAIL_PROVIDERS: readonly DomainEmailProvider[] = ['CLOUDFLARE', 'RESEND', 'SES'];

interface StoredTransport {
  provider: DomainEmailProvider;
  credentials: string;
}

export interface EmailTransport {
  slug: string;
  fallbackSlug?: string;
  settings: Record<string, unknown>;
  /** Tenant-wide sender, only used when the transport comes from email.config. */
  sender?: { fromEmail?: string; fromName?: string; replyTo?: string };
  isActive: boolean;
}

function readStored(raw: unknown): StoredTransport | null {
  if (!raw || typeof raw !== 'object') return null;
  const t = raw as Partial<StoredTransport>;
  if (!t.provider || !DOMAIN_EMAIL_PROVIDERS.includes(t.provider) || typeof t.credentials !== 'string') return null;
  return { provider: t.provider, credentials: t.credentials };
}

function storedCredentials(stored: StoredTransport): Record<string, string> {
  return (decryptCredentials<Record<string, string>>(stored.credentials) ?? {}) as Record<string, string>;
}

/** A host bound to this tenant, otherwise the primary domain: host-less mail (admin alerts) sends as the primary brand. */
export async function findSenderDomain(host?: string | null): Promise<Domain | null> {
  const bound = await findTenantDomain(host);
  if (bound) return bound;
  return getBasePrisma().domain.findFirst({ where: withTenantWhere({ isPrimary: true }) });
}

export async function resolveEmailTransport(domain: Domain | null): Promise<EmailTransport | null> {
  const own = readStored(domain?.emailTransport);
  if (own) return { slug: own.provider.toLowerCase(), settings: storedCredentials(own), isActive: true };

  const cfg = (await getConfig<Record<string, any>>('email.config')) ?? null;
  if (!cfg || typeof cfg !== 'object') return null;
  const slug = String(cfg.provider ?? 'resend').toLowerCase();
  const creds = cfg.credentials ? ((decryptCredentials(cfg.credentials) as Record<string, unknown>) ?? {}) : {};
  return {
    slug,
    fallbackSlug: cfg.fallbackProvider ? String(cfg.fallbackProvider).toLowerCase() : undefined,
    settings: { ...cfg, ...(cfg[slug] ?? {}), ...creds },
    sender: {
      fromEmail: cfg.fromAddress ?? cfg.fromEmail ?? undefined,
      fromName: cfg.fromName ?? undefined,
      replyTo: typeof cfg.replyTo === 'string' && cfg.replyTo.trim() ? cfg.replyTo.trim() : undefined,
    },
    isActive: cfg.isActive !== false,
  };
}

function mask(secret: string): string {
  return secret.slice(0, 4) + '••••••••';
}

export async function toTransportDto(domain: Domain): Promise<DomainEmailTransportDto> {
  const own = readStored(domain.emailTransport);
  if (own) {
    const creds = storedCredentials(own);
    return {
      source: 'domain',
      provider: own.provider,
      accountId: creds.accountId ?? '',
      apiToken: creds.apiToken ? mask(creds.apiToken) : '',
      apiKey: creds.apiKey ? mask(creds.apiKey) : '',
      region: creds.region ?? '',
      accessKeyId: creds.accessKeyId ?? '',
      secretAccessKey: creds.secretAccessKey ? mask(creds.secretAccessKey) : '',
    };
  }
  const legacy = await resolveEmailTransport(null);
  return { source: legacy ? 'tenant' : 'none', provider: null, accountId: '', apiToken: '', apiKey: '', region: '', accessKeyId: '', secretAccessKey: '' };
}

export class TransportInputError extends Error {}

// Blank or masked secrets keep the stored value so the form never has to echo them back.
export function buildStoredTransport(input: DomainEmailTransportInput, previous: unknown): StoredTransport | null {
  if (input.provider === null) return null;
  if (!DOMAIN_EMAIL_PROVIDERS.includes(input.provider)) throw new TransportInputError(`Unsupported provider: ${String(input.provider)}`);
  const prev = readStored(previous);
  const prevCreds = prev && prev.provider === input.provider ? storedCredentials(prev) : {};
  // A masked value echoed back (see mask()) means "unchanged", same as blank.
  const text = (v: unknown) => (typeof v === 'string' && !v.includes('••') ? v.trim() : '');

  if (input.provider === 'RESEND') {
    const apiKey = text(input.apiKey) || prevCreds.apiKey || '';
    if (!apiKey) throw new TransportInputError('Resend requires an API key');
    return { provider: 'RESEND', credentials: encryptCredentials({ apiKey }) };
  }
  if (input.provider === 'SES') {
    const region = text(input.region).toLowerCase();
    const accessKeyId = text(input.accessKeyId);
    const secretAccessKey = text(input.secretAccessKey) || prevCreds.secretAccessKey || '';
    if (!region || !accessKeyId || !secretAccessKey) throw new TransportInputError('Amazon SES requires a region, an access key ID and a secret access key');
    if (!isSesRegion(region)) throw new TransportInputError(`Invalid AWS region: ${region}`);
    return { provider: 'SES', credentials: encryptCredentials({ region, accessKeyId, secretAccessKey }) };
  }
  const accountId = text(input.accountId);
  const apiToken = accountId ? text(input.apiToken) || prevCreds.apiToken || '' : '';
  if (accountId && !apiToken) throw new TransportInputError('The Cloudflare REST API needs both an account ID and an API token');
  return { provider: 'CLOUDFLARE', credentials: encryptCredentials(accountId ? { accountId, apiToken } : {}) };
}

export interface EmailSenderSummary {
  id: string;
  name: string;
  provider: string;
  fromEmail: string | null;
  isActive: boolean;
}

/** Domains with their own provider, plus the tenant-wide config when a domain still relies on it. */
export async function listEmailSenders(): Promise<EmailSenderSummary[]> {
  const domains = await getBasePrisma().domain.findMany({ where: withTenantWhere({}), orderBy: { host: 'asc' } });
  const out: EmailSenderSummary[] = [];
  let usesTenant = false;
  for (const d of domains) {
    const own = readStored(d.emailTransport);
    if (!own) {
      usesTenant = true;
      continue;
    }
    out.push({ id: d.id, name: d.host, provider: own.provider, fromEmail: d.fromEmail, isActive: true });
  }
  if (usesTenant || domains.length === 0) {
    const tenant = await resolveEmailTransport(null);
    if (tenant) {
      out.push({ id: 'tenant', name: 'Shared', provider: tenant.slug.toUpperCase(), fromEmail: tenant.sender?.fromEmail ?? null, isActive: tenant.isActive });
    }
  }
  return out;
}
