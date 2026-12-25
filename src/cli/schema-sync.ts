import { existsSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { COMPOSED_SCHEMA_DIR, PLUGINS_MODULE_FILE, manifestHasSchema, readManifest } from './plugin-manifest';
import { runSchemaCompose } from './schema-compose';

// Runs before every dev / build / db:push so prisma/composed always matches the current core schema.
export async function runSchemaSync(root: string): Promise<'composed' | 'cleared' | 'noop'> {
  if (manifestHasSchema(readManifest(root))) {
    await runSchemaCompose(['--plugins', PLUGINS_MODULE_FILE, '--out', COMPOSED_SCHEMA_DIR], root);
    return 'composed';
  }
  const composed = join(root, COMPOSED_SCHEMA_DIR);
  if (!existsSync(composed)) return 'noop';
  rmSync(composed, { recursive: true, force: true });
  process.stdout.write(`schema:sync removed ${COMPOSED_SCHEMA_DIR} (no plugin schemas)\n`);
  return 'cleared';
}
