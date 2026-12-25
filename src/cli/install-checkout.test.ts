import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { mkdtempSync, rmSync, existsSync, readFileSync, writeFileSync, mkdirSync, symlinkSync, cpSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import JSZip from 'jszip';
import { sha256 } from './pack-install.js';
import { MarketplaceClient, writeCredentials, type FetchFn } from './marketplace-client.js';

const runSchemaCompose = vi.fn(async (_args: string[], _root?: string) => {});
vi.mock('./schema-compose', () => ({ runSchemaCompose }));

const { runInstallWith } = await import('./install.js');
const { probePackHasSchema } = await import('./plugin-activation.js');

const REPO_NODE_MODULES = resolve(__dirname, '../../node_modules');

interface PluginPackOptions {
  version?: string;
  factory?: string;
  exportName?: string;
  schema?: boolean;
}

async function buildPluginZip(opts: PluginPackOptions = {}): Promise<Buffer> {
  const zip = new JSZip();
  const autonnel = opts.factory ? { factory: opts.factory } : undefined;
  zip.file(
    'package.json',
    JSON.stringify({
      name: '@autonnel/plugin-cod',
      version: opts.version ?? '1.0.0',
      exports: { '.': './src/index.ts' },
      engines: { autonnel: '>=1.0.0' },
      ...(autonnel ? { autonnel } : {}),
    }),
  );
  // The comment makes a source-text scan disagree with actually loading the plugin.
  const schema = opts.schema === false ? ' /* no schemaExtension */' : ", schemaExtension: 'model CodLead {\\n  id String @id\\n  tenantId String\\n}'";
  zip.file(
    'src/index.ts',
    `export function ${opts.exportName ?? 'codPlugin'}() { return { name: 'cod'${schema} }; }\n`,
  );
  return zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' });
}

interface Ctx {
  zip: Buffer;
  version: string;
}

function pluginApi(ctx: Ctx): FetchFn {
  return async (url) => {
    if (url.endsWith('/api/cli/orders')) {
      return new Response(
        JSON.stringify({
          items: [
            { item: '@autonnel/plugin-cod', slug: 'plugin-cod', kind: 'plugin', version: ctx.version, orderToken: 'ot', purchasedAt: '2026-12-01T00:00:00.000Z' },
          ],
        }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      );
    }
    if (url.endsWith('/api/cli/download-url')) {
      return new Response(
        JSON.stringify({ url: 'http://s3.test/x', key: 'k', version: ctx.version, sha256: sha256(ctx.zip) }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      );
    }
    throw new Error(`unexpected url ${url}`);
  };
}

function toArrayBuffer(buf: Buffer): ArrayBuffer {
  const ab = new ArrayBuffer(buf.byteLength);
  new Uint8Array(ab).set(buf);
  return ab;
}

function seedCheckout(root: string): void {
  writeFileSync(join(root, 'package.json'), JSON.stringify({ name: 'autonnel', version: '1.31.0', dependencies: {} }, null, 2));
  mkdirSync(join(root, 'src', 'integration'), { recursive: true });
  writeFileSync(join(root, 'src', 'integration', 'plugins-integration.ts'), '');
  mkdirSync(join(root, 'src', 'cli'), { recursive: true });
  writeFileSync(join(root, 'docker-compose.yml'), '');
  symlinkSync(REPO_NODE_MODULES, join(root, 'node_modules'), 'dir');
  writeCredentials(root, { accessToken: 'AT', tokenType: 'Bearer', scope: '', issuer: 'http://h', obtainedAt: '' });
}

async function install(root: string, ctx: Ctx, logs: string[], extra: Record<string, unknown> = {}) {
  const client = new MarketplaceClient({ base: 'http://h', fetchImpl: pluginApi(ctx) });
  return runInstallWith(['plugin-cod'], {
    consumerRoot: root,
    client,
    log: (m) => logs.push(m),
    cliFile: join(root, 'src', 'cli', 'install.ts'),
    fetchImpl: async () => ({ ok: true, status: 200, arrayBuffer: async () => toArrayBuffer(ctx.zip) }),
    ...extra,
  });
}

describe('runInstallWith in an OSS checkout', () => {
  let tmp: string;
  beforeEach(() => {
    tmp = mkdtempSync(join(tmpdir(), 'autonnel-install-oss-'));
    runSchemaCompose.mockClear();
  });
  afterEach(() => rmSync(tmp, { recursive: true, force: true }));

  it('writes the manifest item, regenerates the plugins module, composes and prints next steps', async () => {
    seedCheckout(tmp);
    const logs: string[] = [];
    const ok = await install(tmp, { zip: await buildPluginZip({ factory: 'codPlugin' }), version: '1.0.0' }, logs);
    expect(ok).toBe(true);

    const manifest = JSON.parse(readFileSync(join(tmp, 'autonnel.plugins.json'), 'utf8'));
    expect(manifest.items).toEqual([
      { slug: 'plugin-cod', packageName: '@autonnel/plugin-cod', version: '1.0.0', dir: 'plugin-cod', factory: 'codPlugin', hasSchema: true },
    ]);
    expect(readFileSync(join(tmp, 'autonnel.plugins.ts'), 'utf8')).toContain(
      "import { codPlugin as plugin0 } from '@autonnel/plugin-cod';",
    );
    expect(runSchemaCompose).toHaveBeenCalledWith(['--plugins', 'autonnel.plugins.ts', '--out', 'prisma/composed'], tmp);
    expect(JSON.parse(readFileSync(join(tmp, 'package.json'), 'utf8')).dependencies['@autonnel/plugin-cod']).toBe(
      'file:./packages/plugin-cod',
    );

    const out = logs.join('\n');
    expect(out).toContain('pnpm install');
    expect(out).toContain('pnpm db:push');
    expect(out).toContain('Docker: docker compose -f docker-compose.yml -f docker-compose.build.yml up --build');
    expect(out).not.toContain('astro.config');
    expect(readFileSync(join(tmp, 'autonnel.plugins.json'), 'utf8')).not.toContain('probe');
    expect(existsSync(join(tmp, 'packages', 'plugin-cod', 'src', 'index.ts'))).toBe(true);
  }, 60_000);

  it('records hasSchema false for a plugin without schemaExtension and skips db:push', async () => {
    seedCheckout(tmp);
    const logs: string[] = [];
    const ok = await install(tmp, { zip: await buildPluginZip({ factory: 'codPlugin', schema: false }), version: '1.0.0' }, logs);
    expect(ok).toBe(true);
    expect(JSON.parse(readFileSync(join(tmp, 'autonnel.plugins.json'), 'utf8')).items[0].hasSchema).toBe(false);
    expect(runSchemaCompose).not.toHaveBeenCalled();
    expect(logs.join('\n')).not.toContain('pnpm db:push');
  }, 60_000);

  it('reinstalling the same slug leaves one item with the new version and one dependency', async () => {
    seedCheckout(tmp);
    const probeHasSchema = async () => ({ hasSchema: true, via: 'load' as const });
    await install(tmp, { zip: await buildPluginZip({ factory: 'codPlugin' }), version: '1.0.0' }, [], { probeHasSchema });
    const ok = await install(tmp, { zip: await buildPluginZip({ factory: 'codPlugin', version: '1.1.0' }), version: '1.1.0' }, [], {
      probeHasSchema,
    });
    expect(ok).toBe(true);
    const items = JSON.parse(readFileSync(join(tmp, 'autonnel.plugins.json'), 'utf8')).items;
    expect(items).toHaveLength(1);
    expect(items[0].version).toBe('1.1.0');
    const deps = JSON.parse(readFileSync(join(tmp, 'package.json'), 'utf8')).dependencies;
    expect(Object.keys(deps)).toEqual(['@autonnel/plugin-cod']);
  });

  it('leaves no manifest and no packages/<dir> when the factory is not exported', async () => {
    seedCheckout(tmp);
    const logs: string[] = [];
    const zip = await buildPluginZip({ factory: 'codPlugin', exportName: 'somethingElse' });
    const ok = await install(tmp, { zip, version: '1.0.0' }, logs, { probeHasSchema: async () => ({ hasSchema: true, via: 'load' as const }) });
    expect(ok).toBe(false);
    expect(existsSync(join(tmp, 'autonnel.plugins.json'))).toBe(false);
    expect(existsSync(join(tmp, 'autonnel.plugins.ts'))).toBe(false);
    expect(existsSync(join(tmp, 'packages', 'plugin-cod'))).toBe(false);
    expect(logs.join('\n')).toContain('autonnel.factory "codPlugin" is not exported by src/index.ts');
  });

  it('keeps the previously installed version when an upgrade fails validation', async () => {
    seedCheckout(tmp);
    const probeHasSchema = async () => ({ hasSchema: true, via: 'load' as const });
    await install(tmp, { zip: await buildPluginZip({ factory: 'codPlugin' }), version: '1.0.0' }, [], { probeHasSchema });
    const bad = await buildPluginZip({ factory: 'codPlugin', exportName: 'other', version: '2.0.0' });
    expect(await install(tmp, { zip: bad, version: '2.0.0' }, [], { probeHasSchema })).toBe(false);
    expect(readFileSync(join(tmp, 'packages', 'plugin-cod', 'src', 'index.ts'), 'utf8')).toContain('codPlugin');
    expect(JSON.parse(readFileSync(join(tmp, 'autonnel.plugins.json'), 'utf8')).items[0].version).toBe('1.0.0');
  });

  it('prints the pnpm usage line in a checkout', async () => {
    seedCheckout(tmp);
    const logs: string[] = [];
    expect(await runInstallWith([], { consumerRoot: tmp, log: (m) => logs.push(m) })).toBe(false);
    expect(logs).toEqual(['Usage: pnpm autonnel install <item> [--version <v>]']);
  });

  it('refuses to run from a published CLI inside a checkout', async () => {
    seedCheckout(tmp);
    const logs: string[] = [];
    const ok = await install(tmp, { zip: await buildPluginZip(), version: '1.0.0' }, logs, {
      cliFile: join(tmp, 'node_modules', 'autonnel', 'dist', 'cli', 'index.js'),
    });
    expect(ok).toBe(false);
    expect(logs).toContain('This is an Autonnel source checkout. Run: pnpm autonnel install plugin-cod');
    expect(existsSync(join(tmp, 'packages'))).toBe(false);
  });
});

describe('runInstallWith --from-dir', () => {
  let tmp: string;
  let src: string;
  const prevEnv = process.env.AUTONNEL_INSTALL_LOCAL;
  beforeEach(async () => {
    tmp = mkdtempSync(join(tmpdir(), 'autonnel-install-local-'));
    src = mkdtempSync(join(tmpdir(), 'autonnel-install-src-'));
    const zip = await JSZip.loadAsync(await buildPluginZip({ factory: 'codPlugin' }));
    for (const [name, file] of Object.entries(zip.files)) {
      if (file.dir) continue;
      mkdirSync(join(src, name, '..'), { recursive: true });
      writeFileSync(join(src, name), await file.async('nodebuffer'));
    }
    mkdirSync(join(src, 'node_modules', 'dep'), { recursive: true });
    writeFileSync(join(src, 'node_modules', 'dep', 'index.js'), '');
  });
  afterEach(() => {
    rmSync(tmp, { recursive: true, force: true });
    rmSync(src, { recursive: true, force: true });
    if (prevEnv === undefined) delete process.env.AUTONNEL_INSTALL_LOCAL;
    else process.env.AUTONNEL_INSTALL_LOCAL = prevEnv;
  });

  it('is rejected without AUTONNEL_INSTALL_LOCAL=1', async () => {
    delete process.env.AUTONNEL_INSTALL_LOCAL;
    seedCheckout(tmp);
    const logs: string[] = [];
    const ok = await runInstallWith(['plugin-cod', '--from-dir', src], {
      consumerRoot: tmp,
      log: (m) => logs.push(m),
      cliFile: join(tmp, 'src', 'cli', 'install.ts'),
    });
    expect(ok).toBe(false);
    expect(logs).toContain('--from-dir is for local testing only');
    expect(existsSync(join(tmp, 'packages'))).toBe(false);
  });

  it('rejects item names that would target the packages dir or the repo root', async () => {
    process.env.AUTONNEL_INSTALL_LOCAL = '1';
    seedCheckout(tmp);
    for (const item of ['..', '.', '@scope/..']) {
      const logs: string[] = [];
      const ok = await runInstallWith([item, '--from-dir', src], {
        consumerRoot: tmp,
        log: (m) => logs.push(m),
        cliFile: join(tmp, 'src', 'cli', 'install.ts'),
      });
      expect(ok, item).toBe(false);
      expect(logs.join('\n')).toMatch(/not a usable package directory name/);
    }
    expect(existsSync(join(tmp, 'package.json'))).toBe(true);
    expect(existsSync(join(tmp, 'packages'))).toBe(false);
  });

  it('refuses a pack whose name is already a non-pack dependency', async () => {
    process.env.AUTONNEL_INSTALL_LOCAL = '1';
    seedCheckout(tmp);
    const pkgPath = join(tmp, 'package.json');
    const pkg = JSON.parse(readFileSync(pkgPath, 'utf8'));
    pkg.dependencies['@autonnel/plugin-cod'] = '^1.0.0';
    writeFileSync(pkgPath, JSON.stringify(pkg, null, 2));
    const logs: string[] = [];
    const ok = await runInstallWith(['plugin-cod', '--from-dir', src], {
      consumerRoot: tmp,
      log: (m) => logs.push(m),
      cliFile: join(tmp, 'src', 'cli', 'install.ts'),
      probeHasSchema: async () => ({ hasSchema: false, via: 'load' as const }),
    });
    expect(ok).toBe(false);
    expect(logs).toContain(
      'package.json already depends on @autonnel/plugin-cod (^1.0.0). Remove that dependency before installing this pack.',
    );
    expect(JSON.parse(readFileSync(pkgPath, 'utf8')).dependencies['@autonnel/plugin-cod']).toBe('^1.0.0');
    expect(existsSync(join(tmp, 'packages', 'plugin-cod'))).toBe(false);
    expect(existsSync(join(tmp, 'autonnel.plugins.json'))).toBe(false);
  });

  it('copies the directory without node_modules and records it in the manifest', async () => {
    process.env.AUTONNEL_INSTALL_LOCAL = '1';
    seedCheckout(tmp);
    rmSync(join(tmp, '.autonnel'), { recursive: true, force: true });
    const ok = await runInstallWith(['plugin-cod', '--from-dir', src], {
      consumerRoot: tmp,
      log: () => {},
      cliFile: join(tmp, 'src', 'cli', 'install.ts'),
      probeHasSchema: async () => ({ hasSchema: false, via: 'load' as const }),
    });
    expect(ok).toBe(true);
    expect(existsSync(join(tmp, 'packages', 'plugin-cod', 'src', 'index.ts'))).toBe(true);
    expect(existsSync(join(tmp, 'packages', 'plugin-cod', 'node_modules'))).toBe(false);
    const items = JSON.parse(readFileSync(join(tmp, 'autonnel.plugins.json'), 'utf8')).items;
    expect(items).toEqual([
      { slug: 'plugin-cod', packageName: '@autonnel/plugin-cod', version: '1.0.0', dir: 'plugin-cod', factory: 'codPlugin', hasSchema: false },
    ]);
  });
});

const PLUGIN_COD_SOURCE = resolve(__dirname, '../../../plugins/packages/plugin-cod');

describe.skipIf(!existsSync(PLUGIN_COD_SOURCE))('runInstallWith --from-dir with the real plugin-cod pack', () => {
  let tmp: string;
  let src: string;
  const prevEnv = process.env.AUTONNEL_INSTALL_LOCAL;
  beforeEach(() => {
    tmp = mkdtempSync(join(tmpdir(), 'autonnel-install-cod-'));
    src = mkdtempSync(join(tmpdir(), 'autonnel-install-cod-src-'));
    cpSync(PLUGIN_COD_SOURCE, src, { recursive: true, filter: (p) => !p.includes('node_modules') });
    const pkg = JSON.parse(readFileSync(join(src, 'package.json'), 'utf8'));
    pkg.autonnel = { ...pkg.autonnel, factory: 'codPlugin' };
    writeFileSync(join(src, 'package.json'), JSON.stringify(pkg, null, 2));
    process.env.AUTONNEL_INSTALL_LOCAL = '1';
  });
  afterEach(() => {
    rmSync(tmp, { recursive: true, force: true });
    rmSync(src, { recursive: true, force: true });
    if (prevEnv === undefined) delete process.env.AUTONNEL_INSTALL_LOCAL;
    else process.env.AUTONNEL_INSTALL_LOCAL = prevEnv;
  });

  it('sanitises the pack and loads it through Vite to learn hasSchema', async () => {
    seedCheckout(tmp);
    const expectedSchema = readdirSync(join(src, 'src')).some(
      (f) => !f.includes('.test.') && readFileSync(join(src, 'src', f), 'utf8').includes('export const schemaExtension'),
    );
    let probed: { hasSchema: boolean; via: 'load' | 'scan' } | undefined;
    const logs: string[] = [];
    const ok = await runInstallWith(['plugin-cod', '--from-dir', src], {
      consumerRoot: tmp,
      log: (m) => logs.push(m),
      cliFile: join(tmp, 'src', 'cli', 'install.ts'),
      probeHasSchema: async (root, dir, factory, log) => (probed = await probePackHasSchema(root, dir, factory, log)),
    });
    expect(ok, logs.join('\n')).toBe(true);
    expect(probed).toEqual({ hasSchema: expectedSchema, via: 'load' });

    const pkg = JSON.parse(readFileSync(join(tmp, 'packages', 'plugin-cod', 'package.json'), 'utf8'));
    expect(pkg.peerDependencies?.autonnel).toBeUndefined();
    expect(pkg.engines.autonnel).toBeDefined();
    const tsconfig = JSON.parse(readFileSync(join(tmp, 'packages', 'plugin-cod', 'tsconfig.json'), 'utf8'));
    expect(tsconfig.extends).toBeUndefined();
    expect(JSON.parse(readFileSync(join(tmp, 'autonnel.plugins.json'), 'utf8')).items[0]).toMatchObject({
      slug: 'plugin-cod',
      factory: 'codPlugin',
      hasSchema: expectedSchema,
    });
    expect(readdirSync(tmp).some((f) => f.startsWith('.autonnel-probe-'))).toBe(false);
  }, 60_000);
});
