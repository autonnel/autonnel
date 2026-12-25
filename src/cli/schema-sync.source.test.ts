import { describe, it, expect } from 'vitest';
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSchemaSync } from './schema-sync';

describe('runSchemaSync in a source checkout', () => {
  it('loads a plugins module that imports runtime values from autonnel/*', async () => {
    const root = mkdtempSync(join(tmpdir(), 'autonnel-schema-sync-src-'));
    mkdirSync(join(root, 'src/integration'), { recursive: true });
    writeFileSync(join(root, 'src/integration/plugins-integration.ts'), '');
    writeFileSync(
      join(root, 'autonnel.plugins.json'),
      JSON.stringify({ items: [{ slug: 'hb', packageName: '@x/hb', version: '1.0.0', dir: 'hb', factory: 'default', hasSchema: true }] }),
    );
    writeFileSync(
      join(root, 'autonnel.plugins.ts'),
      "import { satisfiesRange } from 'autonnel/lib/plugins/semver-range';\n" +
        "export function createPlugins() {\n" +
        "  return [{ name: 'hb', version: '1.0.0', schemaExtension: satisfiesRange('1.2.0', '^1.0.0') ? 'model PluginHeartbeat {\\n  id String @id\\n  tenantId String\\n}\\n' : undefined }];\n" +
        '}\n',
    );
    expect(await runSchemaSync(root)).toBe('composed');
    expect(readFileSync(join(root, 'prisma/composed/plugin-hb.prisma'), 'utf8')).toContain('model PluginHeartbeat');
  });
});
