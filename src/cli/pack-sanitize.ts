import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { isAbsolute, join, relative, resolve } from 'node:path';

type Deps = Record<string, string>;

interface PackJson {
  dependencies?: Deps;
  peerDependencies?: Deps;
  devDependencies?: Deps;
  [k: string]: unknown;
}

// Options tsconfig.base.json of the plugins monorepo supplies that Vite/esbuild actually read.
const STANDALONE_COMPILER_OPTIONS = {
  module: 'ESNext',
  moduleResolution: 'Bundler',
  target: 'ES2022',
  strict: true,
};

function dropKeys(deps: Deps | undefined, shouldDrop: (name: string, spec: string) => boolean): string[] {
  if (!deps) return [];
  const dropped = Object.keys(deps).filter((name) => shouldDrop(name, deps[name]));
  for (const name of dropped) delete deps[name];
  return dropped;
}

// In a checkout autonnel is the project itself; a peer on it makes pnpm fetch it from the
// registry, and link: specs point into the plugins monorepo that is not there.
function sanitizePackageJson(dir: string): string[] {
  const path = join(dir, 'package.json');
  const pkg = JSON.parse(readFileSync(path, 'utf8')) as PackJson;
  const notes: string[] = [];

  if (dropKeys(pkg.peerDependencies, (name) => name === 'autonnel').length) {
    notes.push('removed autonnel from peerDependencies (the checkout is autonnel itself)');
    if (Object.keys(pkg.peerDependencies!).length === 0) delete pkg.peerDependencies;
  }
  if (dropKeys(pkg.dependencies, (name) => name === 'autonnel').length) {
    notes.push('removed autonnel from dependencies (the checkout is autonnel itself)');
    if (Object.keys(pkg.dependencies!).length === 0) delete pkg.dependencies;
  }
  const droppedDev = dropKeys(pkg.devDependencies, (name, spec) => name === 'autonnel' || spec.startsWith('link:'));
  if (droppedDev.length) {
    notes.push(`removed devDependencies ${droppedDev.join(', ')} (they only resolve inside the plugins monorepo)`);
    if (Object.keys(pkg.devDependencies!).length === 0) delete pkg.devDependencies;
  }

  if (notes.length) writeFileSync(path, JSON.stringify(pkg, null, 2) + '\n');
  return notes;
}

function escapesDir(dir: string, spec: string): boolean {
  if (!spec.startsWith('./') && !spec.startsWith('../')) return false;
  const rel = relative(dir, resolve(dir, spec));
  return rel.startsWith('..') || isAbsolute(rel);
}

function hasTsx(dir: string): boolean {
  return readdirSync(dir, { withFileTypes: true }).some((entry) =>
    entry.isDirectory()
      ? entry.name !== 'node_modules' && hasTsx(join(dir, entry.name))
      : entry.name.endsWith('.tsx'),
  );
}

function sanitizeTsconfig(dir: string): string[] {
  const path = join(dir, 'tsconfig.json');
  if (!existsSync(path)) return [];
  let config: { extends?: unknown; compilerOptions?: Record<string, unknown>; [k: string]: unknown };
  try {
    config = JSON.parse(readFileSync(path, 'utf8'));
  } catch {
    return ['tsconfig.json is not plain JSON; left unchanged'];
  }
  const specs = typeof config.extends === 'string' ? [config.extends] : Array.isArray(config.extends) ? config.extends : [];
  if (!specs.some((s) => typeof s === 'string' && escapesDir(dir, s))) return [];

  delete config.extends;
  const compilerOptions = { ...config.compilerOptions };
  const defaults: Record<string, unknown> = hasTsx(dir)
    ? { jsx: 'react-jsx', ...STANDALONE_COMPILER_OPTIONS }
    : STANDALONE_COMPILER_OPTIONS;
  for (const [key, value] of Object.entries(defaults)) if (!(key in compilerOptions)) compilerOptions[key] = value;
  config.compilerOptions = compilerOptions;
  writeFileSync(path, JSON.stringify(config, null, 2) + '\n');
  return ['rewrote tsconfig.json without its extends outside the pack'];
}

export function sanitizeExtractedPack(dir: string): string[] {
  return [...sanitizePackageJson(dir), ...sanitizeTsconfig(dir)];
}
