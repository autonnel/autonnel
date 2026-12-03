import { ApiError } from '@/lib/api/define-route';
import { base64ToBytes } from '@/lib/utils/base64';
import { DomainFileError, isTextContentType, type DomainFileMeta } from '@/modules/site-config/domain/domain-file';
import type { DomainFileDto } from '@/contracts/site-config';

export function toFileDto(f: DomainFileMeta): DomainFileDto {
  return {
    id: f.id,
    path: f.path,
    contentType: f.contentType,
    size: f.size,
    sha256: f.sha256,
    updatedAt: f.updatedAt.toISOString(),
    isText: isTextContentType(f.contentType),
  };
}

export type FileWrite = { path?: string; contentType?: string; content?: Uint8Array };

function optionalString(value: unknown, field: string): string | undefined {
  if (value === undefined || value === null || value === '') return undefined;
  if (typeof value !== 'string') throw new ApiError(400, `${field} must be a string`);
  return value;
}

export function decodeContent(content: unknown, encoding: unknown): Uint8Array | undefined {
  if (content === undefined || content === null) return undefined;
  if (typeof content !== 'string') throw new ApiError(400, 'content must be a string');
  if (encoding === undefined || encoding === 'utf8') return new TextEncoder().encode(content);
  if (encoding !== 'base64') throw new ApiError(400, 'encoding must be utf8 or base64');
  try {
    return base64ToBytes(content);
  } catch {
    throw new ApiError(400, 'content is not valid base64');
  }
}

// Uploads arrive as multipart (path, contentType, file); the text editor sends JSON. defineRoute only
// parses JSON, so a multipart body is still unread on the request here.
export async function readFileWrite(request: Request, input: Record<string, unknown> | null): Promise<FileWrite> {
  const ct = request.headers.get('content-type') ?? '';
  if (ct.includes('multipart/form-data')) {
    const form = await request.formData().catch(() => null);
    if (!form) throw new ApiError(400, 'Invalid form data');
    const file = form.get('file');
    return {
      path: optionalString(form.get('path') ?? undefined, 'path'),
      contentType: optionalString(form.get('contentType') ?? undefined, 'contentType'),
      content: file instanceof File ? new Uint8Array(await file.arrayBuffer()) : undefined,
    };
  }
  if (!input || typeof input !== 'object') throw new ApiError(400, 'Invalid request body');
  return {
    path: optionalString(input.path, 'path'),
    contentType: optionalString(input.contentType, 'contentType'),
    content: decodeContent(input.content, input.encoding),
  };
}

export async function asApiErrors<T>(fn: () => Promise<T>): Promise<T> {
  try {
    return await fn();
  } catch (err) {
    if (err instanceof DomainFileError) throw new ApiError(err.status, err.message);
    throw err;
  }
}
