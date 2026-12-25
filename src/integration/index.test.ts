import { describe, it, expect, vi } from "vitest";
import autonnel from "./index";
import { enumerateCoreRoutes } from "./inject-routes";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

describe("autonnel() integration", () => {
  it("returns an AstroIntegration that registers middleware on config:setup", () => {
    const integration = autonnel();
    expect(integration.name).toBe("autonnel");
    const addMiddleware = vi.fn();
    const updateConfig = vi.fn();
    const injectRoute = vi.fn();
    integration.hooks["astro:config:setup"]!({ addMiddleware, updateConfig, injectRoute, command: "build", config: {} } as any);
    expect(addMiddleware).toHaveBeenCalledWith(expect.objectContaining({ order: "pre", entrypoint: expect.stringContaining("middleware") }));
  });

  function runSetup(options: Parameters<typeof autonnel>[0] = {}) {
    const injectRoute = vi.fn();
    const updateConfig = vi.fn();
    autonnel(options).hooks["astro:config:setup"]!({ addMiddleware: vi.fn(), updateConfig, injectRoute, command: "build", config: {} } as any);
    const patterns = injectRoute.mock.calls.map(([r]) => r.pattern as string);
    const defines = Object.assign({}, ...updateConfig.mock.calls.map(([c]) => c?.vite?.define ?? {}));
    return { patterns, defines };
  }

  it("never injects the OSS marketplace page and marks the build as an overlay", () => {
    expect(enumerateCoreRoutes(pathToFileURL(join(process.cwd(), "src/integration/index.ts")).href).map((r) => r.pattern)).toContain("/marketplace");
    const { patterns, defines } = runSetup();
    expect(patterns.length).toBeGreaterThan(0);
    expect(patterns).toContain("/marketing");
    expect(patterns).not.toContain("/marketplace");
    expect(defines.__AUTONNEL_OVERLAY__).toBe("true");
  });

  it("keeps the consumer's own route exclusions alongside the marketplace one", () => {
    const { patterns } = runSetup({ excludeRoutes: ["/overview"] });
    expect(patterns).not.toContain("/overview");
    expect(patterns).not.toContain("/marketplace");
    expect(patterns).toContain("/marketing");
  });
});

