import { getCache } from '@/lib/adapters/cache';

export const DOMAIN_FILES_INDEX_TTL = 600;
export const DOMAIN_FILES_BLOB_TTL = 86400;

export function indexKey(tenantId: string, host: string): string {
  return `domain-files:index:${tenantId}:${host}`;
}

export function writtenKey(tenantId: string, host: string): string {
  return `domain-files:written:${tenantId}:${host}`;
}

export function blobKey(domainId: string, sha256: string): string {
  return `domain-files:blob:${domainId}:${sha256}`;
}

// The stamp lets an index load that raced this write see it and skip caching its stale snapshot.
export async function invalidateDomainFilesIndex(tenantId: string, host: string): Promise<void> {
  const cache = getCache();
  await cache.set(writtenKey(tenantId, host), Date.now(), DOMAIN_FILES_INDEX_TTL);
  await cache.delete(indexKey(tenantId, host));
}
