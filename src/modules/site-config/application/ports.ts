import type { Domain, DomainIdentity } from '../domain/domain';
import type { DomainFileMeta } from '../domain/domain-file';
import type { GlobalScript } from '../domain/global-script';

export interface DomainRepository {
  list(): Promise<Domain[]>;
  findById(id: string): Promise<Domain | null>;
  findByHost(host: string): Promise<Domain | null>;
  /** Host uniqueness is GLOBAL: host routing must resolve to exactly one tenant. */
  findByHostAcrossTenants(host: string): Promise<{ tenantId: string } | null>;
  create(domain: Domain): Promise<Domain>;
  /** Atomically clear every other primary flag and set this id as primary. */
  setPrimary(id: string): Promise<Domain>;
  updateIdentity(id: string, identity: DomainIdentity): Promise<Domain>;
  updateStorage(id: string, input: { staticSubdomain: string | null; storage: unknown }): Promise<Domain>;
  delete(id: string): Promise<void>;
}

export interface GlobalScriptRepository {
  list(domainId: string): Promise<GlobalScript[]>;
  findById(id: string): Promise<GlobalScript | null>;
  create(script: GlobalScript): Promise<GlobalScript>;
  update(script: GlobalScript): Promise<GlobalScript>;
  delete(id: string): Promise<void>;
}

export type DomainFileWrite = { path: string; contentType: string; content: Uint8Array; size: number; sha256: string };

export interface DomainFileRepository {
  list(domainId: string): Promise<DomainFileMeta[]>;
  findById(id: string): Promise<DomainFileMeta | null>;
  findByPath(domainId: string, path: string): Promise<DomainFileMeta | null>;
  readContent(domainId: string, path: string): Promise<{ meta: DomainFileMeta; content: Uint8Array } | null>;
  create(domainId: string, input: DomainFileWrite): Promise<DomainFileMeta>;
  update(id: string, patch: Partial<DomainFileWrite>): Promise<DomainFileMeta>;
  delete(id: string): Promise<void>;
  usage(domainId: string): Promise<{ count: number; bytes: number }>;
}
