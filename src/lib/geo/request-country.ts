// The country feeds cache keys and stored rows, so only well-formed ISO-3166 alpha-2 codes
// are honoured. Cloudflare's XX (unknown) and T1 (Tor) are not countries.
const COUNTRY_CODE = /^[A-Z]{2}$/;

export function normalizeCountry(raw: string | null | undefined): string | null {
  if (!raw) return null;
  const upper = raw.trim().toUpperCase();
  if (upper === 'XX') return null;
  return COUNTRY_CODE.test(upper) ? upper : null;
}

export function requestCountry(request: Request): string | null {
  const cf = (request as { cf?: { country?: unknown } }).cf;
  const fromRuntime = typeof cf?.country === 'string' ? normalizeCountry(cf.country) : null;
  if (fromRuntime) return fromRuntime;
  // The header is only set by Cloudflare's edge; without cf-ray anyone could have sent it.
  return request.headers.get('cf-ray') ? normalizeCountry(request.headers.get('cf-ipcountry')) : null;
}
