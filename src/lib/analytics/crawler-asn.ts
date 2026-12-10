// Networks whose traffic is never a person clicking an ad: the ad platforms' own crawlers (Meta
// re-opens every ad link from its data centers with a fresh fbclid and runs the page's JS) and
// cloud hosts. Networks real people browse through (Cloudflare and Akamai relays such as iCloud
// Private Relay, carriers, transit providers) must never be listed.
export const CRAWLER_ASNS: readonly number[] = [
  32934, 54115, 63293, // Meta
  16509, 14618, // Amazon AWS
  396982, // Google Cloud
  8075, // Microsoft Azure
  2914, // NTT America: a transit network, listed because the only ad clicks seen from it are Meta crawlers posing as phones
  45102, // Alibaba Cloud
  132203, 45090, // Tencent Cloud
  14061, // DigitalOcean
  24940, // Hetzner
  16276, // OVH
  63949, // Akamai Connected Cloud (Linode)
  20473, // Vultr
  60068, // Datacamp
  51167, // Contabo
];

const CRAWLER_SET = new Set(CRAWLER_ASNS);

export function isCrawlerAsn(asn: number | null | undefined): boolean {
  return asn != null && CRAWLER_SET.has(asn);
}

// For a nullable integer ASN column: rows without an ASN (before 1.13.0, off Workers) pass.
export function notCrawlerAsnSql(column: string): string {
  return `(${column} IS NULL OR ${column} <> ALL(ARRAY[${CRAWLER_ASNS.join(',')}]))`;
}
