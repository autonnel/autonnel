import { getCache, MemoryCacheAdapter } from '@/lib/adapters/cache';
import { getCurrentTenantId } from '@/lib/tenant/context';
import { findTenantDomain } from '@/lib/branding/domain-identity';
import { base64ToBytes, bytesToBase64 } from '@/lib/utils/base64';
import { getTenantPrisma } from '@/modules/platform/infra/prisma-tenant-extension';
import { PrismaDomainFileRepository } from '@/modules/site-config/infra/prisma/domain-file.repository';
import { isFileShapedPath, type DomainFileMeta } from '@/modules/site-config/domain/domain-file';
import { isReservedAtServeTime } from './reserved-file-paths';
import { blobKey, DOMAIN_FILES_BLOB_TTL, DOMAIN_FILES_INDEX_TTL, indexKey, invalidateDomainFilesIndex, writtenKey } from './domain-files-cache';

type IndexEntry = { sha256: string; contentType: string; size: number };
type HostIndex = { domainId: string; files: Record<string, IndexEntry> };
type FileBody = { entry: IndexEntry; content: Uint8Array };

export type DomainFilesSource = {
  findDomain(host: string): Promise<{ id: string } | null>;
  list(domainId: string): Promise<DomainFileMeta[]>;
  read(domainId: string, path: string): Promise<{ meta: DomainFileMeta; content: Uint8Array } | null>;
};

function defaultSource(): DomainFilesSource {
  const repo = () => new PrismaDomainFileRepository(getTenantPrisma());
  return {
    findDomain: findTenantDomain,
    list: (domainId) => repo().list(domainId),
    read: (domainId, path) => repo().readContent(domainId, path),
  };
}

function normalizeHost(host: string | null | undefined): string | null {
  return host?.trim().toLowerCase().replace(/:\d+$/, '') || null;
}

// Unknown hosts are never cached, so forged Host headers cannot fill the cache. An index whose
// load overlapped a write is returned but not cached, so it cannot outlive that write's invalidation.
async function loadIndex(tenantId: string, host: string, source: DomainFilesSource): Promise<HostIndex | null> {
  const cache = getCache();
  const key = indexKey(tenantId, host);
  const cached = await cache.get<HostIndex>(key);
  if (cached) return cached;
  const startedAt = Date.now();
  const domain = await source.findDomain(host);
  if (!domain) return null;
  const files: Record<string, IndexEntry> = {};
  for (const f of await source.list(domain.id)) files[f.path] = { sha256: f.sha256, contentType: f.contentType, size: f.size };
  const index = { domainId: domain.id, files };
  const writtenAt = await cache.get<number>(writtenKey(tenantId, host));
  if (writtenAt === null || writtenAt < startedAt) await cache.set(key, index, DOMAIN_FILES_INDEX_TTL);
  return index;
}

async function loadBody(tenantId: string, host: string, domainId: string, path: string, entry: IndexEntry, source: DomainFilesSource): Promise<FileBody | null> {
  const cache = getCache();
  // The in-process memory cache has no size cap, so file bodies never go there.
  const cacheBlobs = !(cache instanceof MemoryCacheAdapter);
  if (cacheBlobs) {
    const cached = await cache.get<string>(blobKey(domainId, entry.sha256));
    if (cached !== null) return { entry, content: base64ToBytes(cached) };
  }
  const row = await source.read(domainId, path);
  if (!row || row.meta.sha256 !== entry.sha256) await invalidateDomainFilesIndex(tenantId, host);
  if (!row) return null;
  if (cacheBlobs) await cache.set(blobKey(domainId, row.meta.sha256), bytesToBase64(row.content), DOMAIN_FILES_BLOB_TTL);
  return { entry: { sha256: row.meta.sha256, contentType: row.meta.contentType, size: row.meta.size }, content: row.content };
}

async function findFile(host: string | null, path: string, source: DomainFilesSource): Promise<FileBody | null> {
  const normalized = normalizeHost(host);
  if (!normalized) return null;
  const tenantId = getCurrentTenantId();
  const index = await loadIndex(tenantId, normalized, source);
  const entry = index?.files[path];
  if (!index || !entry) return null;
  return loadBody(tenantId, normalized, index.domainId, path, entry, source);
}

export async function serveDomainFile(
  request: Request,
  host: string | null,
  pathname: string,
  source: DomainFilesSource = defaultSource(),
): Promise<Response | null> {
  if (request.method !== 'GET' && request.method !== 'HEAD') return null;
  if (pathname === '/robots.txt' || !isFileShapedPath(pathname) || isReservedAtServeTime(pathname)) return null;
  const file = await findFile(host, pathname, source);
  if (!file) return null;
  const etag = `"${file.entry.sha256}"`;
  const headers = new Headers({
    'content-type': file.entry.contentType,
    etag,
    'cache-control': 'public, max-age=300',
    'x-content-type-options': 'nosniff',
  });
  if (request.headers.get('if-none-match') === etag) return new Response(null, { status: 304, headers });
  headers.set('content-length', String(file.content.byteLength));
  return new Response(request.method === 'HEAD' ? null : (file.content as Uint8Array<ArrayBuffer>), { status: 200, headers });
}

export async function readDomainFileText(host: string | null, path: string, source: DomainFilesSource = defaultSource()): Promise<string | null> {
  const file = await findFile(host, path, source);
  return file ? new TextDecoder().decode(file.content) : null;
}
