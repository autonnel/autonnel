import type { AstroIntegration } from "astro";
import { resolveOptions, type AutonnelOptions } from "./config";
import { registerAuthoringComponents } from "./authoring-components";
import { setupAutonnelPlugins } from "./plugins-integration";
import { registerPlugins } from "./register-plugins";
import { CORE_SRC_DIR } from "./cloudflare-base";
import { enumerateCoreRoutes, filterRoutes } from "./inject-routes";
import { resolveCommitId } from "./git-commit";
import { copyCorePublicAssets, corePublicAssetsVitePlugin, listPublicFiles } from "./core-public-assets";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

// Pages that only exist in the open-source build; overlays never serve them.
const OSS_ONLY_ROUTES = ["/marketplace"];

function consumerPublicDir(config: { root?: URL; publicDir?: URL }): string {
  if (config.publicDir) return fileURLToPath(config.publicDir);
  return config.root ? join(fileURLToPath(config.root), "public") : "";
}

export default function autonnel(options: AutonnelOptions = {}): AstroIntegration {
  const resolved = resolveOptions(options);
  const corePublicDir = join(CORE_SRC_DIR, "..", "public");
  return {
    name: "autonnel",
    hooks: {
      "astro:config:setup": (params: any) => {
        const { addMiddleware, updateConfig, injectRoute, config } = params;
        registerAuthoringComponents();

        // Inject the core console/storefront/api routes. The injected pages are core SOURCE files
        // importing via `@/...`; the consumer must resolve that alias to the package src and mark
        // the package src `ssr.noExternal` (defineAutonnelCloudflareConfig in ./cloudflare-preset does both).
        // Astro's updateConfig does not reliably apply a resolver plugin / alias from here, so this stays consumer-side.
        const routes = filterRoutes(enumerateCoreRoutes(import.meta.url), [...resolved.excludeRoutes, ...OSS_ONLY_ROUTES]);
        for (const route of routes) {
          injectRoute({ pattern: route.pattern, entrypoint: route.entrypoint });
        }

        // Runs before the core middleware is added: the runtime plugins middleware must come first.
        setupAutonnelPlugins(
          params,
          {
            plugins: resolved.plugins,
            pluginsModule: resolved.pluginsModule,
            builtinAssets: {
              modulePath: join(CORE_SRC_DIR, "lib/storefront/reserved-file-paths.ts"),
              paths: [...new Set([...listPublicFiles(corePublicDir), ...listPublicFiles(consumerPublicDir(config))])].sort(),
            },
          },
          registerPlugins,
        );

        const mwName = import.meta.url.includes("/dist/") ? "../middleware.js" : "../middleware.ts";
        addMiddleware({ order: "pre", entrypoint: new URL(mwName, import.meta.url).pathname });
        updateConfig({
          vite: {
            plugins: [corePublicAssetsVitePlugin(corePublicDir, consumerPublicDir(config))],
            define: {
              __AUTONNEL_COMMIT__: JSON.stringify(resolveCommitId()),
              __AUTONNEL_WHITE_LABEL__: JSON.stringify(resolved.whiteLabel),
              __AUTONNEL_OVERLAY__: "true",
            },
          },
        });
      },
      "astro:build:done": ({ dir, logger }: any) => {
        const copied = copyCorePublicAssets(corePublicDir, dir);
        if (copied.length > 0) logger?.info?.(`copied ${copied.length} core public assets`);
      },
    },
  };
}
