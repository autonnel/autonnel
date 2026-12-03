import { z } from "zod";
import { getProbeSecret } from "@/lib/agent/probe/secret";
import { PROBE_HEADER, signProbe, type ProbeSide } from "@/lib/agent/probe/signature";
import { getDomainRepository } from "@/lib/repositories/domain.repository";
import { hostMatchesAdminPattern } from "@/lib/runtime/admin-host";
import { resolveRenderBackend, type RenderBackend } from "@/lib/agent/probe/render-backend";
import { fetchRenderedContent, type BrowserRenderingCredentials, type BrowserRenderingFetch } from "@/lib/services/page-import/cf-browser-rendering";
import { BrowserRenderingHttpError } from "@/lib/services/page-import/errors";
import { ResponseTooLargeError, safeFetch, type SafeFetchOptions } from "@/lib/utils/safe-url";
import { McpRequestError } from "../tool-errors";
import type { AnyMcpToolDefinition } from "../tool-definition";

export const PROBE_MAX_HOPS = 5;
export const PROBE_HOP_TIMEOUT_MS = 10_000;
export const PROBE_MAX_BODY_BYTES = 512 * 1024;
export const RENDER_BUDGET_MS = 20_000;
export const RENDER_MAX_ITEMS = 20;
export const RENDER_API_MAX_BYTES = 2 * 1024 * 1024;
const RENDER_API_GOTO_TIMEOUT_MS = 15_000;
const RENDER_API_NOTE =
  "Console errors and failed requests need the Workers Browser Rendering binding; this result came from the Browser Rendering API.";
const RENDER_NOT_CONFIGURED =
  "render_page needs the Workers Browser Rendering binding (BROWSER) or a Browser Rendering API key in Settings → Integrations.";
const MAX_TEXT = 500;

type HostMatcher = (host: string) => boolean;

export interface ProbeDeps {
  fetch: (url: string, opts: SafeFetchOptions) => Promise<Response>;
  hostMatcher: () => Promise<HostMatcher>;
  secret: () => Promise<string>;
  now: () => number;
}

export interface ProbeHop {
  url: string;
  status: number;
  location: string | null;
  ms: number;
  external: boolean;
}

export interface ProbeResult {
  // Numeric and always present so tier A watch rules can alert on them: 0 means no final response.
  status: number;
  failedChecks: number;
  hops: ProbeHop[];
  final: { url: string; status: number; host: string; contains: boolean | null } | null;
  checks: Array<{ name: "status" | "host" | "contains"; ok: boolean; actual: number | string | boolean | null }> | null;
  note: string | null;
}

const sideSchema = z.enum(["visitor", "blocked"]).optional();
const urlSchema = z
  .string()
  .max(2048)
  .url()
  .refine((v) => /^https?:\/\//i.test(v), { message: "url must be http or https" });

const probeInput = z
  .object({
    url: urlSchema,
    as: sideSchema,
    expect: z
      .object({
        status: z.number().int().min(100).max(599).optional(),
        host: z.string().trim().min(1).max(253).optional(),
        contains: z.string().min(1).max(200).optional(),
      })
      .strict()
      .optional(),
  })
  .strict();

const renderInput = z.object({ url: urlSchema, as: sideSchema }).strict();

type ProbeInput = z.infer<typeof probeInput>;
type RenderInput = z.infer<typeof renderInput>;

async function tenantHostMatcher(): Promise<HostMatcher> {
  const domains = await getDomainRepository().list();
  const hosts = new Set(domains.map((d) => d.host.trim().toLowerCase()));
  return (host) => hosts.has(host) || hostMatchesAdminPattern(host);
}

function tenantTarget(raw: string, isTenant: HostMatcher): URL {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new McpRequestError(`Invalid url: "${raw}"`);
  }
  if (!/^https?:$/.test(url.protocol)) throw new McpRequestError("url must be http or https");
  if (!isTenant(url.hostname.toLowerCase())) {
    throw new McpRequestError(`${url.hostname} is not one of this store's domains. Only the store's own domains can be probed.`);
  }
  return url;
}

function sign(secret: string, url: URL, side: ProbeSide): Promise<string> {
  return signProbe({ secret, host: url.hostname, path: url.pathname, side });
}

async function readText(res: Response, maxBytes: number, timeoutMs: number): Promise<string> {
  if (!res.body) return "";
  const reader = res.body.getReader();
  const timer = setTimeout(() => reader.cancel().catch(() => {}), timeoutMs);
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    while (total < maxBytes) {
      const { value, done } = await reader.read();
      if (done) break;
      const take = value.subarray(0, maxBytes - total);
      chunks.push(take);
      total += take.byteLength;
    }
  } catch {
    // A body that breaks off is matched on what arrived.
  } finally {
    clearTimeout(timer);
  }
  await reader.cancel().catch(() => {});
  const bytes = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return new TextDecoder().decode(bytes);
}

function discard(res: Response): void {
  res.body?.cancel().catch(() => {});
}

function errorMessage(error: unknown): string {
  return (error instanceof Error ? error.message : String(error)).slice(0, MAX_TEXT);
}

export async function probeUrl(input: ProbeInput, deps: ProbeDeps): Promise<ProbeResult> {
  const isTenant = await deps.hostMatcher();
  let current = tenantTarget(input.url, isTenant);
  const side: ProbeSide = input.as ?? "visitor";
  const secret = await deps.secret();
  const wantsText = input.expect?.contains !== undefined;
  const hops: ProbeHop[] = [];
  let final: ProbeResult["final"] = null;
  let note: string | null = null;

  while (true) {
    const host = current.hostname.toLowerCase();
    const external = !isTenant(host);
    const headers: Record<string, string> = external ? {} : { [PROBE_HEADER]: await sign(secret, current, side) };
    const started = deps.now();
    let res: Response;
    try {
      res = await deps.fetch(current.href, {
        schemes: ["https:", "http:"],
        followRedirects: false,
        timeoutMs: PROBE_HOP_TIMEOUT_MS,
        headers,
      });
    } catch (error) {
      note = `Request to ${current.href} failed: ${errorMessage(error)}`;
      break;
    }
    const ms = deps.now() - started;
    const rawLocation = res.status >= 300 && res.status < 400 ? res.headers.get("location") : null;
    let next: URL | null = null;
    if (rawLocation) {
      try {
        next = new URL(rawLocation, current);
      } catch {
        note = `Hop ${hops.length + 1} redirected to an invalid location: ${rawLocation.slice(0, MAX_TEXT)}`;
      }
    }
    hops.push({ url: current.href, status: res.status, location: next?.href ?? rawLocation, ms, external });

    if (external || !next) {
      const contains = wantsText && !next ? (await readText(res, PROBE_MAX_BODY_BYTES, PROBE_HOP_TIMEOUT_MS)).includes(input.expect!.contains!) : null;
      if (contains === null) discard(res);
      final = { url: current.href, status: res.status, host, contains: wantsText ? contains ?? false : null };
      if (external) {
        note = `Left this store's domains at ${host}: that hop was fetched once without the probe header and not followed further.`;
      }
      break;
    }
    discard(res);
    if (hops.length >= PROBE_MAX_HOPS) {
      note = `Stopped after ${PROBE_MAX_HOPS} hops without reaching a final page (a redirect loop or a long chain).`;
      break;
    }
    current = next;
  }

  const checks = buildChecks(input.expect, final);
  return {
    status: final?.status ?? 0,
    failedChecks: checks?.filter((c) => !c.ok).length ?? 0,
    hops,
    final,
    checks,
    note,
  };
}

function buildChecks(expect: ProbeInput["expect"], final: ProbeResult["final"]): ProbeResult["checks"] {
  if (!expect) return null;
  const checks: NonNullable<ProbeResult["checks"]> = [];
  if (expect.status !== undefined) {
    checks.push({ name: "status", ok: final?.status === expect.status, actual: final?.status ?? null });
  }
  if (expect.host !== undefined) {
    checks.push({ name: "host", ok: final?.host === expect.host.toLowerCase(), actual: final?.host ?? null });
  }
  if (expect.contains !== undefined) {
    checks.push({ name: "contains", ok: final?.contains === true, actual: final?.contains ?? null });
  }
  return checks;
}

interface RenderRequestLike {
  url(): string;
  headers(): Record<string, string>;
  continue(overrides?: { headers?: Record<string, string> }): Promise<void>;
  failure?(): { errorText: string } | null;
}

interface RenderResponseLike {
  url(): string;
  status(): number;
}

interface RenderPageLike {
  on(event: "console", listener: (message: { type(): string; text(): string }) => void): unknown;
  on(event: "pageerror", listener: (error: unknown) => void): unknown;
  on(event: "request" | "requestfailed", listener: (request: RenderRequestLike) => void): unknown;
  on(event: "response", listener: (response: RenderResponseLike) => void): unknown;
  setRequestInterception(enabled: boolean): Promise<void>;
  goto(url: string, options: { waitUntil: "load"; timeout: number }): Promise<RenderResponseLike | null>;
  url(): string;
  title(): Promise<string>;
}

export interface RenderBrowserLike {
  newPage(): Promise<RenderPageLike>;
  close(): Promise<void>;
}

export interface RenderDeps {
  backend: () => Promise<RenderBackend | null>;
  launch: (binding: unknown) => Promise<RenderBrowserLike>;
  fetch: BrowserRenderingFetch;
  hostMatcher: () => Promise<HostMatcher>;
  secret: () => Promise<string>;
}

export interface RenderResult {
  finalUrl: string;
  status: number | null;
  title: string;
  consoleErrors: string[];
  failedRequests: Array<{ url: string; error: string }>;
  note?: string;
}

async function launchPuppeteer(binding: unknown): Promise<RenderBrowserLike> {
  const puppeteer = await import("@cloudflare/puppeteer");
  return (await puppeteer.default.launch(binding as never)) as unknown as RenderBrowserLike;
}

function withDeadline<T>(promise: Promise<T>, ms: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(
      () => reject(new McpRequestError(`The page did not finish loading within ${RENDER_BUDGET_MS / 1000} seconds.`)),
      Math.max(0, ms),
    );
  });
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}

function stripProbeHeader(headers: Record<string, string>): Record<string, string> {
  return Object.fromEntries(Object.entries(headers).filter(([name]) => name.toLowerCase() !== PROBE_HEADER));
}

export async function renderPage(input: RenderInput, deps: RenderDeps): Promise<RenderResult> {
  const target = tenantTarget(input.url, await deps.hostMatcher());
  const backend = await deps.backend();
  if (!backend) throw new McpRequestError(RENDER_NOT_CONFIGURED);
  const side: ProbeSide = input.as ?? "visitor";
  const secret = await deps.secret();
  return backend.kind === "binding"
    ? renderWithBinding(target, side, secret, backend.binding, deps)
    : renderWithApi(target, side, secret, backend.credentials, deps);
}

const ENTITIES: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', "#39": "'", apos: "'", nbsp: " " };

function htmlTitle(html: string): string {
  const match = /<title[^>]*>([\s\S]*?)<\/title>/i.exec(html);
  if (!match) return "";
  return match[1]
    .replace(/&(amp|lt|gt|quot|#39|apos|nbsp);/g, (_, name: string) => ENTITIES[name])
    .replace(/\s+/g, " ")
    .trim();
}

function redact(text: string, credentials: BrowserRenderingCredentials): string {
  return [credentials.apiToken, credentials.accountId].reduce((out, secret) => out.split(secret).join("[redacted]"), text);
}

function apiError(error: unknown, credentials: BrowserRenderingCredentials): McpRequestError {
  if (error instanceof McpRequestError) return error;
  if (error instanceof BrowserRenderingHttpError) {
    if (error.status === 401 || error.status === 403) {
      return new McpRequestError(
        `The Browser Rendering API rejected the API key (HTTP ${error.status}). Check it in Settings → Integrations; the token needs the Browser Rendering - Edit permission.`,
      );
    }
    if (error.status === 429) {
      const wait = error.retryAfter ? `; retry after ${error.retryAfter} seconds` : "; retry later";
      return new McpRequestError(`The Browser Rendering API is rate limiting this account${wait}.`);
    }
    const detail = redact(error.body, credentials).slice(0, MAX_TEXT);
    return new McpRequestError(`The Browser Rendering API could not render the page (HTTP ${error.status})${detail ? `: ${detail}` : "."}`);
  }
  if (error instanceof Error && (error.name === "AbortError" || error.name === "TimeoutError")) {
    return new McpRequestError(`The page did not finish loading within ${RENDER_BUDGET_MS / 1000} seconds.`);
  }
  if (error instanceof ResponseTooLargeError) {
    return new McpRequestError(`The rendered page is larger than ${RENDER_API_MAX_BYTES / 1024 / 1024} MB.`);
  }
  return new McpRequestError(`The Browser Rendering API request failed: ${redact(errorMessage(error), credentials)}`);
}

async function renderWithApi(
  target: URL,
  side: ProbeSide,
  secret: string,
  credentials: BrowserRenderingCredentials,
  deps: RenderDeps,
): Promise<RenderResult> {
  // The API may also send this header to subresources; it is bound to the page host and path for 5 minutes.
  const header = await sign(secret, target, side);
  let rendered: Awaited<ReturnType<typeof fetchRenderedContent>>;
  try {
    rendered = await withDeadline(
      fetchRenderedContent({
        credentials,
        cacheTTL: 0,
        timeoutMs: RENDER_BUDGET_MS,
        maxBytes: RENDER_API_MAX_BYTES,
        fetch: deps.fetch,
        body: {
          url: target.href,
          gotoOptions: { waitUntil: "networkidle2", timeout: RENDER_API_GOTO_TIMEOUT_MS },
          setExtraHTTPHeaders: { [PROBE_HEADER]: header },
        },
      }),
      RENDER_BUDGET_MS,
    );
  } catch (error) {
    throw apiError(error, credentials);
  }
  const { html, meta } = rendered;
  const title = typeof meta.title === "string" && meta.title ? meta.title : htmlTitle(html);
  return {
    finalUrl: typeof meta.finalUrl === "string" && meta.finalUrl ? meta.finalUrl : target.href,
    status: typeof meta.status === "number" ? meta.status : null,
    title: title.slice(0, MAX_TEXT),
    consoleErrors: [],
    failedRequests: [],
    note: RENDER_API_NOTE,
  };
}

async function renderWithBinding(
  target: URL,
  side: ProbeSide,
  secret: string,
  binding: unknown,
  deps: RenderDeps,
): Promise<RenderResult> {
  const pageHost = target.hostname.toLowerCase();
  const deadline = Date.now() + RENDER_BUDGET_MS;
  const consoleErrors: string[] = [];
  const failedRequests: RenderResult["failedRequests"] = [];
  const pushError = (text: string) => {
    if (consoleErrors.length < RENDER_MAX_ITEMS) consoleErrors.push(text.slice(0, MAX_TEXT));
  };
  const pushFailed = (url: string, error: string) => {
    if (failedRequests.length < RENDER_MAX_ITEMS) failedRequests.push({ url: url.slice(0, MAX_TEXT), error: error.slice(0, MAX_TEXT) });
  };

  const browser = await withDeadline(deps.launch(binding), deadline - Date.now());
  try {
    const page = await browser.newPage();
    page.on("console", (message) => {
      if (message.type() === "error") pushError(message.text());
    });
    page.on("pageerror", (error) => pushError(errorMessage(error)));
    page.on("requestfailed", (request) => pushFailed(request.url(), request.failure?.()?.errorText ?? "failed"));
    page.on("response", (response) => {
      if (response.status() >= 400) pushFailed(response.url(), `HTTP ${response.status()}`);
    });
    await page.setRequestInterception(true);
    // Every request is continued with explicit headers so a probe header can never ride along to another host.
    page.on("request", async (request) => {
      const headers = stripProbeHeader(request.headers());
      try {
        const url = new URL(request.url());
        if (/^https?:$/.test(url.protocol) && url.hostname.toLowerCase() === pageHost) {
          headers[PROBE_HEADER] = await sign(secret, url, side);
        }
      } catch {
        // Not a fetchable URL (data:, blob:); continue it without the header.
      }
      await request.continue({ headers }).catch(() => {});
    });

    const response = await withDeadline(
      page.goto(target.href, { waitUntil: "load", timeout: Math.max(1, deadline - Date.now()) }),
      deadline - Date.now(),
    );
    const title = await withDeadline(page.title(), deadline - Date.now());
    return { finalUrl: page.url(), status: response?.status() ?? null, title: title.slice(0, MAX_TEXT), consoleErrors, failedRequests };
  } finally {
    await browser.close().catch(() => {});
  }
}

function defaultProbeDeps(): ProbeDeps {
  return { fetch: safeFetch, hostMatcher: tenantHostMatcher, secret: getProbeSecret, now: () => Date.now() };
}

export function probeTools(): AnyMcpToolDefinition[] {
  return [
    {
      name: "probe_url",
      title: "Probe a URL",
      description:
        "Request a URL on one of this store's own domains and walk its redirects one hop at a time: returns every hop (status, Location, milliseconds, whether it left the store's domains), the final response, and optional checks on it (expect.status, expect.host, expect.contains: exact text within the first 512 KB). Requests are signed, so the storefront does not count them as visits and Cloaking treats them as the side in `as` (visitor by default, or blocked). A redirect to another site is requested once without the signature and the walk stops there; a chain longer than 5 hops stops with a note. A failed request is reported in note with final null. status is the final status, 0 when there was no response (failed request or more than 5 hops); failedChecks counts the expect checks that did not pass. Use it to confirm a page loads or a redirect lands where it should; watches can observe it.",
      requiredFeature: "PAGES",
      writeAccess: false,
      inputSchema: probeInput,
      handler: (input: ProbeInput) => probeUrl(input, defaultProbeDeps()),
    },
    {
      name: "render_page",
      title: "Render a page",
      description:
        "Load a page on one of this store's own domains in a headless browser and report the final URL, HTTP status, title, console errors and failed requests (at most 20 each, including responses with status 400 or higher). Signed like probe_url, so it is not counted as a visit; `as` picks the Cloaking side. Slower than probe_url (up to 20 seconds); use it when JavaScript errors or broken assets matter. When the deployment uses the Browser Rendering API key instead of the Workers binding, consoleErrors and failedRequests are always empty and note says so.",
      requiredFeature: "PAGES",
      writeAccess: false,
      isAvailable: async () => (await resolveRenderBackend()) !== null,
      inputSchema: renderInput,
      handler: (input: RenderInput) =>
        renderPage(input, {
          backend: resolveRenderBackend,
          launch: launchPuppeteer,
          fetch: safeFetch,
          hostMatcher: tenantHostMatcher,
          secret: getProbeSecret,
        }),
    },
  ];
}
