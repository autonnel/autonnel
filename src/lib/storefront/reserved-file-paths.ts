import { getPublicPluginPaths, getPublicPluginPrefixes } from '@/lib/plugins/registry';
import { PUBLIC_STOREFRONT_PREFIXES } from '@/lib/runtime/admin-host';
import { isReservedPath, type ReservedPaths } from '@/modules/site-config/domain/domain-file';

// Shared through globalThis for the same reason as runtime/env.ts: autonnel-saas bundles the core twice.
const HOLDER_KEY = Symbol.for('autonnel.builtin-asset-paths');
const holder: { paths?: ReadonlySet<string> } = ((globalThis as typeof globalThis & { [HOLDER_KEY]?: { paths?: ReadonlySet<string> } })[HOLDER_KEY] ??= {});

const FILE_ALLOWED_PREFIXES = new Set(['/robots.txt', '/sitemap', '/favicon']);

export function setBuiltinAssetPaths(paths: string[]): void {
  holder.paths = new Set(paths);
}

function prefixes(): string[] {
  return [
    ...PUBLIC_STOREFRONT_PREFIXES.filter((prefix) => !FILE_ALLOWED_PREFIXES.has(prefix)),
    '/api/',
    ...getPublicPluginPrefixes(),
  ];
}

export function getReservedFilePaths(): ReservedPaths {
  return { prefixes: prefixes(), paths: getPublicPluginPaths(), builtin: holder.paths ?? new Set() };
}

export function isReservedAtServeTime(path: string): boolean {
  return isReservedPath(path, { prefixes: prefixes(), paths: getPublicPluginPaths() });
}
