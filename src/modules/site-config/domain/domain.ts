const HOST_RE = /^(?!-)[A-Za-z0-9-]{1,63}(?<!-)(\.[A-Za-z0-9-]{1,63})+$/;

export class InvalidDomainError extends Error {
  constructor(raw: string) {
    super(`Invalid domain: ${raw}. Enter a hostname such as shop.example.com.`);
    this.name = 'InvalidDomainError';
  }
}

// Accepts what people paste (scheme, trailing slash or path) and keeps only the hostname.
export function normalizeHost(raw: string): string {
  const host = raw.trim().toLowerCase().replace(/^[a-z][a-z0-9+.-]*:\/\//, '').replace(/[/?#].*$/, '');
  if (!HOST_RE.test(host)) throw new InvalidDomainError(raw);
  return host;
}

export interface DomainIdentity {
  storeName: string | null;
  logoUrl: string | null;
  faviconUrl: string | null;
  fromEmail: string | null;
  fromName: string | null;
  replyTo: string | null;
  timeZone: string | null;
  noindex: boolean | null;
}

export const EMPTY_DOMAIN_IDENTITY: DomainIdentity = { storeName: null, logoUrl: null, faviconUrl: null, fromEmail: null, fromName: null, replyTo: null, timeZone: null, noindex: null };

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export function normalizeDomainIdentity(raw: Partial<Record<keyof DomainIdentity, unknown>>): DomainIdentity {
  const text = (v: unknown): string | null => (typeof v === 'string' && v.trim() ? v.trim() : null);
  const email = (field: string, v: unknown): string | null => {
    const value = text(v)?.toLowerCase() ?? null;
    if (value && !EMAIL_RE.test(value)) throw new Error(`Invalid ${field}: ${String(v)}`);
    return value;
  };
  const httpsUrl = (label: string, v: unknown): string | null => {
    const value = text(v);
    if (value && !/^https:\/\//i.test(value)) throw new Error(`${label} must start with https://`);
    return value;
  };
  const timeZone = (v: unknown): string | null => {
    const value = text(v);
    if (!value) return null;
    try {
      new Intl.DateTimeFormat('en-US', { timeZone: value });
    } catch {
      throw new Error(`Invalid time zone: ${value}`);
    }
    return value;
  };
  return {
    storeName: text(raw.storeName),
    logoUrl: httpsUrl('Logo URL', raw.logoUrl),
    faviconUrl: httpsUrl('Favicon URL', raw.faviconUrl),
    fromEmail: email('from email', raw.fromEmail),
    fromName: text(raw.fromName),
    replyTo: email('reply-to', raw.replyTo),
    timeZone: timeZone(raw.timeZone),
    noindex: typeof raw.noindex === 'boolean' ? raw.noindex : null,
  };
}

export class Domain {
  private constructor(
    public id: string,
    readonly tenantId: string,
    readonly host: string,
    public isPrimary: boolean,
    public identity: DomainIdentity,
    public staticSubdomain: string | null = null,
    public storage: unknown = null,
  ) {}

  static create(input: { tenantId: string; host: string; isPrimary?: boolean }): Domain {
    return new Domain('', input.tenantId, normalizeHost(input.host), input.isPrimary === true, { ...EMPTY_DOMAIN_IDENTITY });
  }

  static rehydrate(input: { id: string; tenantId: string; host: string; isPrimary: boolean; identity?: DomainIdentity; staticSubdomain?: string | null; storage?: unknown }): Domain {
    return new Domain(
      input.id,
      input.tenantId,
      input.host,
      input.isPrimary,
      input.identity ?? { ...EMPTY_DOMAIN_IDENTITY },
      input.staticSubdomain ?? null,
      input.storage ?? null,
    );
  }
}

export class DomainSet {
  constructor(private readonly domains: Domain[]) {}

  hasPrimary(): boolean {
    return this.domains.some((d) => d.isPrimary);
  }

  primary(): Domain | null {
    return this.domains.find((d) => d.isPrimary) ?? null;
  }

  /** When adding the first domain it becomes primary automatically. */
  resolveNewPrimary(requested: boolean): boolean {
    if (this.domains.length === 0) return true;
    return requested;
  }
}
