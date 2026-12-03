// Only the Workers runtime knows the ASN; there is no Cloudflare header for it to fall back to.
export function requestAsn(request: Request): number | null {
  const asn = (request as { cf?: { asn?: unknown } }).cf?.asn;
  return typeof asn === 'number' && Number.isInteger(asn) && asn > 0 ? asn : null;
}
