import { describe, it, expect, vi, beforeEach } from 'vitest';
import { existsSync, mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const runSchemaCompose = vi.fn(async (_args: string[]) => {});
vi.mock('./schema-compose', () => ({ runSchemaCompose }));

const { runSchemaSync } = await import('./schema-sync');

function rootWith(items: unknown[]): string {
  const root = mkdtempSync(join(tmpdir(), 'autonnel-schema-sync-'));
  writeFileSync(join(root, 'autonnel.plugins.json'), JSON.stringify({ items }));
  return root;
}

describe('runSchemaSync', () => {
  beforeEach(() => runSchemaCompose.mockClear());

  it('does nothing for an empty manifest without a composed dir', async () => {
    expect(await runSchemaSync(rootWith([]))).toBe('noop');
    expect(runSchemaCompose).not.toHaveBeenCalled();
  });

  it('removes a stale composed dir when no plugin has a schema', async () => {
    const root = rootWith([]);
    mkdirSync(join(root, 'prisma/composed'), { recursive: true });
    writeFileSync(join(root, 'prisma/composed/core.prisma'), '');
    expect(await runSchemaSync(root)).toBe('cleared');
    expect(existsSync(join(root, 'prisma/composed'))).toBe(false);
    expect(runSchemaCompose).not.toHaveBeenCalled();
  });

  it('composes into prisma/composed when a plugin has a schema', async () => {
    const root = rootWith([
      { slug: 'cod', packageName: '@autonnel/plugin-cod', version: '1.0.0', dir: 'plugin-cod', factory: 'default', hasSchema: true },
    ]);
    expect(await runSchemaSync(root)).toBe('composed');
    expect(runSchemaCompose).toHaveBeenCalledWith(['--plugins', 'autonnel.plugins.ts', '--out', 'prisma/composed'], root);
  });
});
