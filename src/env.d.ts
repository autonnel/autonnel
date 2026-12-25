/// <reference types="astro/client" />

// Build-time injected by Vite `define` in the autonnel integration / astro configs.
// Undefined when the build host has no git checkout.
declare const __AUTONNEL_COMMIT__: string | undefined;
declare const __AUTONNEL_WHITE_LABEL__: boolean | undefined;
declare const __AUTONNEL_OVERLAY__: boolean | undefined;

declare module 'grapesjs-preset-webpage';
declare module 'grapesjs-blocks-basic';

declare namespace App {
  interface Locals {
    tenantId?: string;

    isStorefront?: boolean;

    // Cloudflare request properties (asn, country, ...) of the original request, when the runtime provides them.
    requestCf?: Record<string, unknown> | null;

    principal?: import('./modules/shared-kernel/principal').Principal | null;
  }
}

interface Env {
  CACHE_KV: KVNamespace;
  HYPERDRIVE: Hyperdrive;
  EMAIL?: SendEmail;

  [key: string]: unknown;
}
