export interface DomainIdentityDto {
  storeName: string | null;
  logoUrl: string | null;
  faviconUrl: string | null;
  fromEmail: string | null;
  fromName: string | null;
  replyTo: string | null;
  timeZone: string | null;
  noindex: boolean | null;
}

export interface DomainStorageDto {
  endpoint: string;
  region: string;
  bucket: string;
  accessKeyId: string;
  secretAccessKey: string;
  keyPrefix: string;
}

export interface DomainDto extends DomainIdentityDto {
  id: string;
  domain: string;
  isPrimary: boolean;
  staticSubdomain: string | null;
  storage: DomainStorageDto | null;
}

export interface DomainStoragePutInput {
  staticSubdomain: string | null;
  /** A secretAccessKey containing **** keeps the stored secret. */
  storage: Partial<DomainStorageDto> | null;
}

export type DomainEmailProvider = 'CLOUDFLARE' | 'RESEND' | 'SES';

export interface DomainEmailTransportDto {
  /** domain: its own provider; tenant: the tenant-wide email.config; none: mail cannot be sent. */
  source: 'domain' | 'tenant' | 'none';
  provider: DomainEmailProvider | null;
  accountId: string;
  /** Masked. */
  apiToken: string;
  /** Masked. */
  apiKey: string;
  region: string;
  accessKeyId: string;
  /** Masked. */
  secretAccessKey: string;
}

export interface DomainEmailTransportInput {
  /** null removes the domain's own provider. */
  provider: DomainEmailProvider | null;
  accountId?: string;
  apiToken?: string;
  apiKey?: string;
  region?: string;
  accessKeyId?: string;
  secretAccessKey?: string;
}

export interface ScriptDto {
  id: string;
  name: string;
  position: 'HEAD' | 'BODY_START' | 'BODY_END';
  content: string;
  enabled: boolean;
  order: number;
}

export interface ScriptCreateInput {
  name: string;
  position: 'HEAD' | 'BODY_START' | 'BODY_END';
  content: string;
  enabled?: boolean;
  order?: number;
}

export interface ScriptUpdateInput {
  name?: string;
  position?: 'HEAD' | 'BODY_START' | 'BODY_END';
  content?: string;
  enabled?: boolean;
  order?: number;
}

export interface DomainFileDto {
  id: string;
  path: string;
  contentType: string;
  size: number;
  sha256: string;
  updatedAt: string;
  isText: boolean;
}

export interface DomainFilesListDto {
  files: DomainFileDto[];
  usage: { count: number; bytes: number };
  limits: { maxFileBytes: number; maxFiles: number; maxBytes: number };
  host: string;
}

/** JSON form of a file write; uploads send the same fields as multipart with a `file` part. */
export interface DomainFileWriteInput {
  path?: string;
  contentType?: string;
  content?: string;
  encoding?: 'utf8' | 'base64';
}

export interface SearchIndexingDto {
  noindex: boolean;
}

export interface DomainPaymentBindingDto {
  accountId: string;
  accountName: string;
  accountActive: boolean;
  settings: Record<string, string>;
}

export interface DomainPaymentProviderDto {
  provider: string;
  displayName: string;
  bindingFields: Array<{ key: string; label: string; placeholder?: string; hint?: string }>;
  binding: DomainPaymentBindingDto | null;
  /** Active accounts of this provider, plus the bound one when it was deactivated. */
  accounts: Array<{ id: string; name: string; isActive: boolean; prefill: Record<string, string> }>;
}

export interface DomainPaymentDto {
  domainId: string;
  providers: DomainPaymentProviderDto[];
}

/** A domain as seen from one payment account: its binding for that account's provider. */
export interface AccountDomainDto {
  id: string;
  host: string;
  binding: Pick<DomainPaymentBindingDto, 'accountId' | 'accountName' | 'settings'> | null;
  /** An active account of another provider is bound, so the domain can still take payments without this one. */
  hasOtherActivePayment: boolean;
}

export interface DomainPaymentPutInput {
  provider: string;
  accountId: string | null;
  settings?: Record<string, string>;
}

export interface SiteConfigContracts {
  'GET /api/settings/domains': { input: null; output: DomainDto[] };
  'POST /api/settings/domains': {
    input: { domain: string; isPrimary?: boolean };
    output: DomainDto;
  };
  'PUT /api/settings/domains/:id': { input: { isPrimary?: boolean; identity?: Partial<DomainIdentityDto> }; output: DomainDto };
  'PUT /api/settings/domains/:id/storage': { input: DomainStoragePutInput; output: DomainDto };
  'DELETE /api/settings/domains/:id': { input: null; output: { success: true } };
  'GET /api/settings/domains/:id/scripts': { input: null; output: ScriptDto[] };
  'POST /api/settings/domains/:id/scripts': { input: ScriptCreateInput; output: ScriptDto };
  'PUT /api/settings/domains/:id/scripts/:scriptId': { input: ScriptUpdateInput; output: ScriptDto };
  'DELETE /api/settings/domains/:id/scripts/:scriptId': { input: null; output: { success: true } };
  'GET /api/settings/domains/:id/files': { input: null; output: DomainFilesListDto };
  'POST /api/settings/domains/:id/files': { input: DomainFileWriteInput; output: DomainFileDto };
  'PUT /api/settings/domains/:id/files/:fileId': { input: DomainFileWriteInput; output: DomainFileDto };
  'DELETE /api/settings/domains/:id/files/:fileId': { input: null; output: { success: true } };
  'GET /api/settings/domains/:id/email': { input: null; output: DomainEmailTransportDto };
  'PUT /api/settings/domains/:id/email': { input: DomainEmailTransportInput; output: DomainEmailTransportDto };
  'POST /api/settings/domains/:id/email/test': { input: { to: string }; output: { ok: boolean; error?: string } };
  'GET /api/settings/domains/:id/payment': { input: null; output: DomainPaymentDto };
  'PUT /api/settings/domains/:id/payment': { input: DomainPaymentPutInput; output: DomainPaymentDto };

  'GET /api/settings/search-indexing': { input: null; output: SearchIndexingDto };
  'PUT /api/settings/search-indexing': { input: SearchIndexingDto; output: SearchIndexingDto };

}
