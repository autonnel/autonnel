import { defineConfig } from 'astro/config';
import { fileURLToPath } from 'url';
import path from 'path';
import { resolveCommitId } from './src/integration/git-commit.ts';
import { defineCloudflareBaseConfig } from './src/integration/cloudflare-base.ts';
import autonnelPlugins from './src/integration/plugins-integration.ts';
import { ossPluginsOptions } from './scripts/plugin-config.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

// https://astro.build/config
export default defineConfig(
  await defineCloudflareBaseConfig({
    root: import.meta.url,
    aliases: { '@': path.resolve(__dirname, './src') },
    define: { __AUTONNEL_COMMIT__: JSON.stringify(resolveCommitId()) },
    integrations: [autonnelPlugins(ossPluginsOptions(__dirname))],
  }),
);
