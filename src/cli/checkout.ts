import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

export function isOssCheckout(root: string): boolean {
  return existsSync(join(root, 'src', 'integration', 'plugins-integration.ts'));
}

function readVersion(pkgPath: string): string | null {
  if (!existsSync(pkgPath)) return null;
  try {
    const pkg = JSON.parse(readFileSync(pkgPath, 'utf8')) as { version?: unknown };
    return typeof pkg.version === 'string' ? pkg.version : null;
  } catch {
    return null;
  }
}

// The engines gate must check the consumer's autonnel, not the CLI's own version.
// A source checkout is autonnel itself, so its own package.json version applies.
export function resolveInstalledAutonnelVersion(root: string): string | null {
  if (isOssCheckout(root)) return readVersion(join(root, 'package.json'));
  return readVersion(join(root, 'node_modules', 'autonnel', 'package.json'));
}
