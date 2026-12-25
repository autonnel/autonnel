import type { AstroUserConfig } from 'astro';
import { existsSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

type VitePlugin = NonNullable<NonNullable<AstroUserConfig['vite']>['plugins']>[number];

function matchExport(subpath: string, exportsMap: Record<string, unknown>): unknown {
  if (subpath in exportsMap) return exportsMap[subpath];
  let best: { prefix: string; target: unknown; match: string } | null = null;
  for (const [key, target] of Object.entries(exportsMap)) {
    const star = key.indexOf('*');
    if (star < 0) continue;
    const prefix = key.slice(0, star);
    const suffix = key.slice(star + 1);
    if (!subpath.startsWith(prefix) || !subpath.endsWith(suffix) || subpath.length < prefix.length + suffix.length) continue;
    if (best && best.prefix.length >= prefix.length) continue;
    best = { prefix, target, match: subpath.slice(prefix.length, subpath.length - suffix.length) };
  }
  if (!best) return undefined;
  const substitute = (t: unknown): unknown =>
    typeof t === 'string'
      ? t.split('*').join(best!.match)
      : t && typeof t === 'object'
        ? Object.fromEntries(Object.entries(t).map(([k, v]) => [k, substitute(v)]))
        : t;
  return substitute(best.target);
}

function importTarget(entry: unknown): string | null {
  if (typeof entry === 'string') return entry;
  if (entry && typeof entry === 'object' && typeof (entry as { import?: unknown }).import === 'string') {
    return (entry as { import: string }).import;
  }
  return null;
}

// In a source checkout the `dist/` targets of the export map do not exist, so plugin imports of
// `autonnel/*` are mapped to the matching core source file.
export function mapCoreSpecifier(spec: string, exportsMap: Record<string, unknown>, coreRoot: string): string | null {
  if (spec !== 'autonnel' && !spec.startsWith('autonnel/')) return null;
  const subpath = spec === 'autonnel' ? '.' : `./${spec.slice('autonnel/'.length)}`;
  const target = importTarget(matchExport(subpath, exportsMap));
  if (!target) return null;
  if (target.startsWith('./dist/')) {
    const base = target.slice('./dist/'.length).replace(/\.js$/, '');
    for (const candidate of [`${base}.ts`, `${base}.tsx`, `${base}/index.ts`]) {
      const file = join(coreRoot, 'src', candidate);
      if (existsSync(file)) return file;
    }
    throw new Error(`autonnel: cannot map ${spec} to core source`);
  }
  return resolve(coreRoot, target);
}

export function coreSelfResolver(coreRoot: string): VitePlugin {
  let exportsMap: Record<string, unknown> | undefined;
  return {
    name: 'autonnel:core-self-resolver',
    enforce: 'pre',
    async resolveId(this: any, id: string, importer: string | undefined, options: any) {
      if (id !== 'autonnel' && !id.startsWith('autonnel/')) return null;
      exportsMap ??= JSON.parse(readFileSync(join(coreRoot, 'package.json'), 'utf8')).exports ?? {};
      const file = mapCoreSpecifier(id, exportsMap!, coreRoot);
      if (!file) return null;
      return (await this.resolve(file, importer, { ...options, skipSelf: true })) ?? file;
    },
  };
}
