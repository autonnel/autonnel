import {
  DomainFileError,
  MAX_BYTES_PER_DOMAIN,
  MAX_FILE_BYTES,
  MAX_FILES_PER_DOMAIN,
  inferContentType,
  validateFilePath,
  type DomainFileMeta,
  type ReservedPaths,
} from '../domain/domain-file';
import type { DomainFileRepository, DomainFileWrite } from './ports';
import { diffFields } from '@/lib/audit/record';
import { recordDomainAudit } from '@/lib/audit/snapshot';

const fileFields = (f: DomainFileMeta, path = f.path) => ({
  [`files.${path}.path`]: f.path,
  [`files.${path}.contentType`]: f.contentType,
  [`files.${path}.size`]: f.size,
  [`files.${path}.sha256`]: f.sha256.slice(0, 16),
});

function recordFile(action: 'domain.file_put' | 'domain.file_deleted', domainId: string, path: string, before: Record<string, unknown>, after: Record<string, unknown>) {
  const verb = action === 'domain.file_put' ? 'Saved' : 'Deleted';
  return recordDomainAudit({ action, domainId, changes: diffFields(before, after), summary: (h) => `${verb} file ${path} on ${h}` });
}

type ContentInput = { contentType?: string; content: Uint8Array };

async function sha256Hex(content: Uint8Array): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', content as Uint8Array<ArrayBuffer>);
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, '0')).join('');
}

function megabytes(bytes: number): string {
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}

const TOKEN = "[A-Za-z0-9!#$&^_.+-]+";
const CONTENT_TYPE = new RegExp(`^${TOKEN}/${TOKEN}(\\s*;\\s*${TOKEN}=(${TOKEN}|"[\\x20\\x21\\x23-\\x5b\\x5d-\\x7e]*"))*$`);

function normalizeContentType(raw: string | undefined, path: string): string {
  const value = raw?.trim();
  if (!value) return inferContentType(path);
  if (value.length > 255 || !CONTENT_TYPE.test(value)) throw new DomainFileError(400, 'Invalid content type, expected e.g. text/plain; charset=utf-8');
  return value;
}

// Every operation is scoped to one domain: a file id from another domain is "not found".
export class ManageDomainFilesService {
  constructor(
    private readonly repo: DomainFileRepository,
    private readonly reserved: () => ReservedPaths,
    private readonly onChange: (domainId: string) => Promise<void>,
  ) {}

  list(domainId: string): Promise<DomainFileMeta[]> {
    return this.repo.list(domainId);
  }

  usage(domainId: string): Promise<{ count: number; bytes: number }> {
    return this.repo.usage(domainId);
  }

  async get(domainId: string, id: string): Promise<DomainFileMeta> {
    const file = await this.repo.findById(id);
    if (!file || file.domainId !== domainId) throw new DomainFileError(404, 'File not found');
    return file;
  }

  async read(domainId: string, path: string): Promise<{ meta: DomainFileMeta; content: Uint8Array }> {
    const file = await this.repo.readContent(domainId, path);
    if (!file) throw new DomainFileError(404, `File not found: ${path}`);
    return file;
  }

  async create(domainId: string, input: ContentInput & { path: string }): Promise<DomainFileMeta> {
    const path = validateFilePath(input.path, this.reserved());
    if (await this.repo.findByPath(domainId, path)) throw new DomainFileError(409, `A file already exists at ${path}`);
    const write = await this.prepare(path, input.contentType, input.content);
    await this.checkLimits(domainId, write.size, 1);
    const created = await this.repo.create(domainId, write);
    await this.onChange(domainId);
    await recordFile('domain.file_put', domainId, created.path, {}, fileFields(created));
    return created;
  }

  async update(domainId: string, id: string, patch: { path?: string; contentType?: string; content?: Uint8Array }): Promise<DomainFileMeta> {
    const existing = await this.get(domainId, id);
    const change: Partial<DomainFileWrite> = {};
    if (patch.path !== undefined && patch.path !== existing.path) {
      change.path = validateFilePath(patch.path, this.reserved());
      if (await this.repo.findByPath(domainId, change.path)) throw new DomainFileError(409, `A file already exists at ${change.path}`);
    }
    if (patch.contentType !== undefined) change.contentType = normalizeContentType(patch.contentType, change.path ?? existing.path);
    if (patch.content !== undefined) {
      const { content, size, sha256 } = await this.prepare(existing.path, undefined, patch.content);
      await this.checkLimits(domainId, size - existing.size, 0);
      Object.assign(change, { content, size, sha256 });
    }
    if (Object.keys(change).length === 0) return existing;
    const before = fileFields(existing);
    const updated = await this.repo.update(id, change);
    await this.onChange(domainId);
    await recordFile('domain.file_put', domainId, updated.path, before, fileFields(updated, existing.path));
    return updated;
  }

  async upsertByPath(domainId: string, path: string, input: ContentInput): Promise<DomainFileMeta> {
    const existing = await this.repo.findByPath(domainId, path);
    if (!existing) return this.create(domainId, { path, ...input });
    return this.update(domainId, existing.id, { content: input.content, ...(input.contentType ? { contentType: input.contentType } : {}) });
  }

  async remove(domainId: string, id: string): Promise<void> {
    const existing = await this.get(domainId, id);
    await this.repo.delete(id);
    await this.onChange(domainId);
    await recordFile('domain.file_deleted', domainId, existing.path, fileFields(existing), {});
  }

  async removeByPath(domainId: string, path: string): Promise<void> {
    const existing = await this.repo.findByPath(domainId, path);
    if (!existing) throw new DomainFileError(404, `File not found: ${path}`);
    await this.remove(domainId, existing.id);
  }

  private async prepare(path: string, contentType: string | undefined, content: Uint8Array): Promise<DomainFileWrite> {
    if (content.byteLength > MAX_FILE_BYTES) throw new DomainFileError(413, `File is larger than ${megabytes(MAX_FILE_BYTES)}`);
    return { path, contentType: normalizeContentType(contentType, path), content, size: content.byteLength, sha256: await sha256Hex(content) };
  }

  private async checkLimits(domainId: string, addedBytes: number, addedFiles: number): Promise<void> {
    const usage = await this.repo.usage(domainId);
    const current = `currently ${usage.count} files, ${megabytes(usage.bytes)}`;
    if (usage.count + addedFiles > MAX_FILES_PER_DOMAIN) {
      throw new DomainFileError(413, `A domain can hold at most ${MAX_FILES_PER_DOMAIN} files (${current})`);
    }
    if (usage.bytes + addedBytes > MAX_BYTES_PER_DOMAIN) {
      throw new DomainFileError(413, `A domain can hold at most ${megabytes(MAX_BYTES_PER_DOMAIN)} of files (${current})`);
    }
  }
}
