import { describe, it, expect, afterEach } from 'vitest';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parseSchemaTables, readPackTables } from './plugin-tables';

describe('parseSchemaTables', () => {
  it('reads model names and their @@map table names', () => {
    const schema = [
      'model CodLead {',
      '  id String @id',
      '  tenantId String',
      '  @@map("cod_leads")',
      '}',
      '',
      'model CodNote {',
      '  id String @id',
      '}',
      'enum CodState { A B }',
    ].join('\n');
    expect(parseSchemaTables(schema)).toEqual([
      { model: 'CodLead', table: 'cod_leads' },
      { model: 'CodNote', table: 'CodNote' },
    ]);
  });

  it('reads models from escaped newlines inside a source string', () => {
    expect(parseSchemaTables("schemaExtension: 'model CodLead {\\n  id String @id\\n  @@map(\\\"cod_leads\\\")\\n}'")).toEqual([
      { model: 'CodLead', table: 'cod_leads' },
    ]);
  });
});

describe('readPackTables', () => {
  let dir: string;
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  it('scans pack sources but not node_modules, deduplicating models', () => {
    dir = mkdtempSync(join(tmpdir(), 'autonnel-tables-'));
    mkdirSync(join(dir, 'src'), { recursive: true });
    mkdirSync(join(dir, 'node_modules', 'dep'), { recursive: true });
    writeFileSync(join(dir, 'src', 'schema.ts'), 'export const schemaExtension = `\nmodel CodLead {\n  id String @id\n  @@map("cod_leads")\n}\n`;');
    writeFileSync(join(dir, 'src', 'schema.test.ts'), 'const s = `model CodLead {\n  @@map("cod_leads")\n}`;');
    writeFileSync(join(dir, 'node_modules', 'dep', 'index.js'), 'const s = `model Other {\n}`;');
    expect(readPackTables(dir)).toEqual([{ model: 'CodLead', table: 'cod_leads' }]);
  });

  it('returns an empty list for a missing directory', () => {
    dir = mkdtempSync(join(tmpdir(), 'autonnel-tables-'));
    expect(readPackTables(join(dir, 'nope'))).toEqual([]);
  });
});
