// Pure helpers shared with client components (no S3 client imports).
import { parse } from 'tldts';

// Registrable domain (eTLD+1) of a host, or '' for IPs, localhost, unknown TLDs and
// hosts under a private suffix such as workers.dev, where `static.<root>` is not ours.
export function getRootDomain(domain: string): string {
  const r = parse(domain, { allowPrivateDomains: true });
  if (r.isIp || r.isPrivate || r.isIcann !== true || !r.domain) return '';
  return r.domain;
}

function staticOnRoot(label: string, host: string | null | undefined): string {
  const root = host ? getRootDomain(host) : '';
  return root ? `https://${label}.${root}` : '';
}

export function getSiteStaticUrl(
  staticSubdomain: string | null | undefined,
  primaryDomain: string | null | undefined,
): string {
  if (!staticSubdomain) return staticOnRoot('static', primaryDomain);
  if (staticSubdomain.includes('.') && !staticSubdomain.startsWith('http')) {
    return `https://${staticSubdomain}`;
  }
  if (staticSubdomain.startsWith('http://') || staticSubdomain.startsWith('https://')) {
    return staticSubdomain.replace(/\/$/, '');
  }
  return staticOnRoot(staticSubdomain, primaryDomain);
}

// A global static host on the primary root (static.primary.com) is the per-site convention,
// so other domains inherit its label rather than the primary's host.
export function globalStaticFallback(
  globalStatic: string | null | undefined,
  primaryDomain: string | null | undefined,
): string | null {
  if (!globalStatic) return null;
  const root = primaryDomain ? getRootDomain(primaryDomain) : '';
  if (!root) return globalStatic;
  let host = globalStatic;
  if (/^https:\/\//i.test(globalStatic)) {
    try {
      const url = new URL(globalStatic);
      if (url.pathname !== '/' && url.pathname !== '') return globalStatic;
      host = url.hostname;
    } catch {
      return globalStatic;
    }
  }
  const suffix = `.${root}`;
  if (!host.toLowerCase().endsWith(suffix)) return globalStatic;
  const label = host.slice(0, -suffix.length);
  return DNS_LABEL.test(label) ? label : globalStatic;
}

const DNS_LABEL = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/i;

function isHostname(value: string): boolean {
  return value.length <= 253 && value.split('.').every((label) => DNS_LABEL.test(label));
}

// Accepts a DNS label, a hostname, or an https URL; returns the problem otherwise.
export function staticSubdomainError(value: string): string | null {
  if (/^http:\/\//i.test(value)) return 'Static domain must use https (http assets are blocked as mixed content)';
  if (/^https:\/\//i.test(value)) {
    let url: URL;
    try {
      url = new URL(value);
    } catch {
      return 'Static domain URL is not valid';
    }
    if (url.username || url.password || url.search || url.hash || !isHostname(url.hostname) || !url.hostname.includes('.')) {
      return 'Static domain URL must be https://host[/path] with no credentials, query or fragment';
    }
    return null;
  }
  if (!isHostname(value)) {
    return 'Static domain must be a DNS label (static), a hostname (static.example.com) or an https URL';
  }
  return null;
}
