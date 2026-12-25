import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { mkdtempSync, rmSync, existsSync, readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { prismaSchemaPath } from '../../scripts/plugin-config.mjs';

const runSchemaCompose = vi.fn(async (_args: string[], _root?: string) => {});
vi.mock('./schema-compose', () => ({ runSchemaCompose }));

const { runUninstallWith } = await import('./uninstall.js');

const COD = { slug: 'plugin-cod', packageName: '@autonnel/plugin-cod', version: '1.0.0', dir: 'plugin-cod', factory: 'codPlugin', hasSchema: true };
const SEO = { slug: 'plugin-seo', packageName: '@autonnel/plugin-seo', version: '1.0.0', dir: 'plugin-seo', factory: 'default', hasSchema: false };

function seed(root: string, items: unknown[]): void {
  writeFileSync(
    join(root, 'package.json'),
    JSON.stringify(
      { name: 'autonnel', version: '1.31.0', dependencies: { zod: '^3', '@autonnel/plugin-cod': 'file:./packages/plugin-cod', '@autonnel/plugin-seo': 'file:./packages/plugin-seo' } },
      null,
      2,
    ),
  );
  mkdirSync(join(root, 'src', 'integration'), { recursive: true });
  writeFileSync(join(root, 'src', 'integration', 'plugins-integration.ts'), '');
  mkdirSync(join(root, 'src', 'cli'), { recursive: true });
  writeFileSync(join(root, 'autonnel.plugins.json'), JSON.stringify({ items }));
  for (const dir of ['plugin-cod', 'plugin-seo']) {
    mkdirSync(join(root, 'packages', dir, 'src'), { recursive: true });
    writeFileSync(join(root, 'packages', dir, 'src', 'index.ts'), '');
  }
  writeFileSync(
    join(root, 'packages', 'plugin-cod', 'src', 'schema.ts'),
    'export const schemaExtension = `\nmodel CodLead {\n  id String @id\n  tenantId String\n  @@map("cod_leads")\n}\n`;\n',
  );
  mkdirSync(join(root, 'prisma', 'composed'), { recursive: true });
  writeFileSync(join(root, 'prisma', 'composed', 'core.prisma'), '');
}

describe('runUninstallWith', () => {
  let tmp: string;
  beforeEach(() => {
    tmp = mkdtempSync(join(tmpdir(), 'autonnel-uninstall-'));
    runSchemaCompose.mockClear();
  });
  afterEach(() => rmSync(tmp, { recursive: true, force: true }));

  const run = (item: string, logs: string[]) =>
    runUninstallWith([item], { consumerRoot: tmp, log: (m) => logs.push(m), cliFile: join(tmp, 'src', 'cli', 'uninstall.ts') });

  it('removing the last schema plugin restores the core schema path and warns about tables', async () => {
    seed(tmp, [COD, SEO]);
    expect(prismaSchemaPath(tmp)).toBe('prisma/composed');
    const logs: string[] = [];
    expect(await run('plugin-cod', logs)).toBe(true);

    expect(prismaSchemaPath(tmp)).toBe('prisma/schema.prisma');
    expect(existsSync(join(tmp, 'prisma', 'composed'))).toBe(false);
    expect(existsSync(join(tmp, 'packages', 'plugin-cod'))).toBe(false);
    expect(existsSync(join(tmp, 'packages', 'plugin-seo'))).toBe(true);
    expect(JSON.parse(readFileSync(join(tmp, 'autonnel.plugins.json'), 'utf8')).items).toEqual([SEO]);
    const module = readFileSync(join(tmp, 'autonnel.plugins.ts'), 'utf8');
    expect(module).not.toContain('plugin-cod');
    expect(module).toContain("import plugin0 from '@autonnel/plugin-seo';");
    expect(JSON.parse(readFileSync(join(tmp, 'package.json'), 'utf8')).dependencies).toEqual({
      zod: '^3',
      '@autonnel/plugin-seo': 'file:./packages/plugin-seo',
    });
    expect(runSchemaCompose).not.toHaveBeenCalled();
    const out = logs.join('\n');
    expect(out).toContain('pnpm install');
    expect(out).toContain("The plugin's database tables were left in place. Drop them manually if you no longer need the data.");
    expect(out).toContain('prisma db push refuses to run');
    expect(logs.at(-1)).toBe('  Tables to drop: cod_leads (model CodLead)');
  });

  it('accepts the package name as well as the slug and skips the tables line for a schemaless plugin', async () => {
    seed(tmp, [COD, SEO]);
    const logs: string[] = [];
    expect(await run('@autonnel/plugin-seo', logs)).toBe(true);
    expect(JSON.parse(readFileSync(join(tmp, 'autonnel.plugins.json'), 'utf8')).items).toEqual([COD]);
    expect(runSchemaCompose).toHaveBeenCalledWith(['--plugins', 'autonnel.plugins.ts', '--out', 'prisma/composed'], tmp);
    expect(logs.join('\n')).not.toContain('database tables');
  });

  it('reports an unknown item and changes nothing', async () => {
    seed(tmp, [COD]);
    const logs: string[] = [];
    expect(await run('plugin-nope', logs)).toBe(false);
    expect(logs).toContain('"plugin-nope" is not installed.');
    expect(JSON.parse(readFileSync(join(tmp, 'autonnel.plugins.json'), 'utf8')).items).toEqual([COD]);
    expect(existsSync(join(tmp, 'autonnel.plugins.ts'))).toBe(false);
  });

  it('refuses to run from a published CLI inside a checkout', async () => {
    seed(tmp, [COD]);
    const logs: string[] = [];
    const ok = await runUninstallWith(['plugin-cod'], {
      consumerRoot: tmp,
      log: (m) => logs.push(m),
      cliFile: join(tmp, 'node_modules', 'autonnel', 'dist', 'cli', 'index.js'),
    });
    expect(ok).toBe(false);
    expect(logs).toContain('This is an Autonnel source checkout. Run: pnpm autonnel uninstall plugin-cod');
    expect(existsSync(join(tmp, 'packages', 'plugin-cod'))).toBe(true);
  });
});
