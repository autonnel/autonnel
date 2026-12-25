import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

export interface PluginTable {
  model: string;
  table: string;
}

// Source files hold the schema inside string literals, so escaped newlines and quotes are unescaped first.
export function parseSchemaTables(text: string): PluginTable[] {
  const source = text.replace(/\\n/g, '\n').replace(/\\"/g, '"');
  const tables: PluginTable[] = [];
  for (const m of source.matchAll(/\bmodel\s+([A-Za-z_][A-Za-z0-9_]*)\s*\{([^}]*)\}/g)) {
    const mapped = /@@map\(\s*(?:name\s*:\s*)?"([^"]+)"\s*\)/.exec(m[2]);
    tables.push({ model: m[1], table: mapped?.[1] ?? m[1] });
  }
  return tables;
}

function sourceFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return entry.name === 'node_modules' ? [] : sourceFiles(path);
    return /\.(?:[cm]?[jt]sx?|prisma)$/.test(entry.name) && !/\.test\./.test(entry.name) ? [path] : [];
  });
}

export function readPackTables(packDir: string): PluginTable[] {
  if (!existsSync(packDir)) return [];
  const byModel = new Map<string, PluginTable>();
  for (const file of sourceFiles(packDir)) {
    for (const t of parseSchemaTables(readFileSync(file, 'utf8'))) if (!byModel.has(t.model)) byModel.set(t.model, t);
  }
  return [...byModel.values()];
}
