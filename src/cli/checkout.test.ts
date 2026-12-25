import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { mkdtempSync, rmSync, mkdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { isOssCheckout, resolveInstalledAutonnelVersion } from './checkout.js';

describe('checkout', () => {
  let root: string;
  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'autonnel-checkout-'));
  });
  afterEach(() => rmSync(root, { recursive: true, force: true }));

  it('uses the root package.json version in a source checkout', () => {
    mkdirSync(join(root, 'src', 'integration'), { recursive: true });
    writeFileSync(join(root, 'src', 'integration', 'plugins-integration.ts'), '');
    writeFileSync(join(root, 'package.json'), JSON.stringify({ name: 'my-shop', version: '1.31.0' }));
    expect(isOssCheckout(root)).toBe(true);
    expect(resolveInstalledAutonnelVersion(root)).toBe('1.31.0');
  });

  it('falls back to node_modules/autonnel outside a checkout', () => {
    mkdirSync(join(root, 'node_modules', 'autonnel'), { recursive: true });
    writeFileSync(join(root, 'node_modules', 'autonnel', 'package.json'), JSON.stringify({ version: '1.30.1' }));
    expect(isOssCheckout(root)).toBe(false);
    expect(resolveInstalledAutonnelVersion(root)).toBe('1.30.1');
  });

  it('returns null when neither exists', () => {
    expect(resolveInstalledAutonnelVersion(root)).toBeNull();
  });
});
