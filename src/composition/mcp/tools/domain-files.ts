import { z } from "zod";
import { makeSiteConfig } from "@/composition/make-site-config";
import { toFileDto } from "@/lib/api/domain-files";
import { base64ToBytes, bytesToBase64 } from "@/lib/utils/base64";
import {
  DomainFileError,
  MAX_BYTES_PER_DOMAIN,
  MAX_FILE_BYTES,
  MAX_FILES_PER_DOMAIN,
  isTextContentType,
} from "@/modules/site-config/domain/domain-file";
import { McpConflictError, McpNotFoundError, McpPayloadTooLargeError, McpRequestError } from "../tool-errors";
import type { AnyMcpToolDefinition } from "../tool-definition";
import { findDomain } from "./domains";

const domainKey = z.string().min(1).describe("Domain id or hostname.");
const filePath = z
  .string()
  .min(1)
  .max(256)
  .describe("Exact request path, e.g. /sitemap.xml or /.well-known/apple-developer-merchantid-domain-association. A missing leading / is added.");
const encoding = z.enum(["utf8", "base64"]);

function normalizePath(path: string): string {
  return path.startsWith("/") ? path : `/${path}`;
}

async function asMcpErrors<T>(fn: () => Promise<T>): Promise<T> {
  try {
    return await fn();
  } catch (err) {
    if (!(err instanceof DomainFileError)) throw err;
    if (err.status === 404) throw new McpNotFoundError(err.message);
    if (err.status === 409) throw new McpConflictError(err.message);
    if (err.status === 413) throw new McpPayloadTooLargeError(err.message);
    throw new McpRequestError(err.message);
  }
}

function decode(content: string, as: "utf8" | "base64"): Uint8Array {
  if (as === "utf8") return new TextEncoder().encode(content);
  try {
    return base64ToBytes(content);
  } catch {
    throw new McpRequestError("content is not valid base64");
  }
}

const RULES =
  "Files are served on the domain's storefront host (never the admin host) at their exact path. A path must end with a file extension or be under /.well-known/, and may not use system paths (/api/, /n/, /_astro/, plugin routes) or built-in static files. Limits: 10 MB per file, 200 files and 50 MB per domain. A robots.txt file replaces the generated one, but is ignored while the domain is noindex. Changes can take up to a minute to appear.";

export function domainFileTools(): AnyMcpToolDefinition[] {
  return [
    {
      name: "list_domain_files",
      title: "List domain files",
      description: `List the files served at fixed paths on a domain (sitemap.xml, ads.txt, verification files), with usage and limits. ${RULES}`,
      requiredFeature: "SETTINGS_DOMAINS",
      writeAccess: false,
      inputSchema: z.object({ domain: domainKey }).strict(),
      async handler(input) {
        const target = await findDomain(input.domain);
        const { files } = makeSiteConfig();
        const [list, usage] = await Promise.all([files.list(target.id), files.usage(target.id)]);
        return {
          files: list.map(toFileDto),
          usage,
          limits: { maxFileBytes: MAX_FILE_BYTES, maxFiles: MAX_FILES_PER_DOMAIN, maxBytes: MAX_BYTES_PER_DOMAIN },
          host: target.host,
        };
      },
    },
    {
      name: "get_domain_file",
      title: "Get domain file",
      description:
        "Read one domain file with its content. encoding defaults to utf8 for text types and base64 otherwise; pass encoding to force either.",
      requiredFeature: "SETTINGS_DOMAINS",
      writeAccess: false,
      inputSchema: z.object({ domain: domainKey, path: filePath, encoding: encoding.optional() }).strict(),
      async handler(input) {
        const target = await findDomain(input.domain);
        const { meta, content } = await asMcpErrors(() => makeSiteConfig().files.read(target.id, normalizePath(input.path)));
        const as = input.encoding ?? (isTextContentType(meta.contentType) ? "utf8" : "base64");
        return {
          ...toFileDto(meta),
          content: as === "utf8" ? new TextDecoder().decode(content) : bytesToBase64(content),
          encoding: as,
        };
      },
    },
    {
      name: "put_domain_file",
      title: "Put domain file",
      description: `Create or replace the file at a path on a domain. Send text with encoding utf8 and binary with encoding base64. contentType is inferred from the extension when omitted. ${RULES}`,
      requiredFeature: "SETTINGS_DOMAINS",
      writeAccess: true,
      inputSchema: z
        .object({
          domain: domainKey,
          path: filePath,
          contentType: z.string().max(255).optional(),
          content: z.string(),
          encoding,
        })
        .strict(),
      async handler(input) {
        const target = await findDomain(input.domain);
        const content = decode(input.content, input.encoding);
        if (content.byteLength > MAX_FILE_BYTES) throw new McpPayloadTooLargeError("File is larger than 10.0 MB");
        return toFileDto(
          await asMcpErrors(() =>
            makeSiteConfig().files.upsertByPath(target.id, normalizePath(input.path), { contentType: input.contentType, content }),
          ),
        );
      },
    },
    {
      name: "delete_domain_file",
      title: "Delete domain file",
      description: "Delete the file at a path on a domain. The path then falls back to whatever the site serves without it.",
      requiredFeature: "SETTINGS_DOMAINS",
      writeAccess: true,
      inputSchema: z.object({ domain: domainKey, path: filePath }).strict(),
      async handler(input) {
        const target = await findDomain(input.domain);
        await asMcpErrors(() => makeSiteConfig().files.removeByPath(target.id, normalizePath(input.path)));
        return { deleted: true };
      },
    },
  ];
}
