export const MAX_FILE_BYTES = 10 * 1024 * 1024;
export const MAX_FILES_PER_DOMAIN = 200;
export const MAX_BYTES_PER_DOMAIN = 50 * 1024 * 1024;
export const MAX_PATH_LENGTH = 255;

export type ReservedPaths = { prefixes: string[]; paths: string[]; builtin: ReadonlySet<string> };

export type DomainFileMeta = {
  id: string;
  domainId: string;
  path: string;
  contentType: string;
  size: number;
  sha256: string;
  createdAt: Date;
  updatedAt: Date;
};

export class DomainFileError extends Error {
  constructor(
    readonly status: 400 | 404 | 409 | 413,
    message: string,
  ) {
    super(message);
    this.name = 'DomainFileError';
  }
}

const WELL_KNOWN = '/.well-known/';
const EXTENSION = /\.[a-z0-9]+$/i;
const SEGMENT = /^[A-Za-z0-9._~-]+$/;

export function isFileShapedPath(pathname: string): boolean {
  return pathname.startsWith(WELL_KNOWN) || EXTENSION.test(pathname);
}

export function isReservedPath(path: string, reserved: Pick<ReservedPaths, 'prefixes' | 'paths'>): boolean {
  if (reserved.prefixes.some((prefix) => path.startsWith(prefix))) return true;
  return reserved.paths.some((p) => path === p || path.startsWith(`${p}/`));
}

export function validateFilePath(path: string, reserved: ReservedPaths): string {
  const fail = (message: string): never => {
    throw new DomainFileError(400, message);
  };
  if (!path.startsWith('/')) fail('Path must start with /');
  if (path.length > MAX_PATH_LENGTH) fail(`Path must be at most ${MAX_PATH_LENGTH} characters`);
  const segments = path.slice(1).split('/');
  for (const segment of segments) {
    if (!segment) fail('Path must not contain empty segments or end with /');
    if (segment === '.' || segment === '..') fail('Path must not contain . or .. segments');
    if (!SEGMENT.test(segment)) fail('Path may only contain letters, digits, ".", "_", "~", "-" and "/"');
  }
  if (!isFileShapedPath(path)) fail('Path must end with a file extension or be under /.well-known/');
  if (isReservedPath(path, reserved)) fail('This path is used by the system and cannot hold a file');
  if (reserved.builtin.has(path)) fail('This path is taken by a built-in file');
  return path;
}

const TYPES: Record<string, string> = {
  txt: 'text/plain',
  html: 'text/html',
  htm: 'text/html',
  css: 'text/css',
  csv: 'text/csv',
  md: 'text/markdown',
  xml: 'application/xml',
  json: 'application/json',
  js: 'application/javascript',
  mjs: 'application/javascript',
  webmanifest: 'application/manifest+json',
  svg: 'image/svg+xml',
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  gif: 'image/gif',
  webp: 'image/webp',
  avif: 'image/avif',
  ico: 'image/x-icon',
  pdf: 'application/pdf',
  zip: 'application/zip',
  mp4: 'video/mp4',
  webm: 'video/webm',
  mp3: 'audio/mpeg',
  woff: 'font/woff',
  woff2: 'font/woff2',
};

const TEXT_TYPES = new Set([
  'application/xml',
  'application/json',
  'application/javascript',
  'application/manifest+json',
  'image/svg+xml',
]);

export function isTextContentType(contentType: string): boolean {
  const base = contentType.split(';')[0]!.trim().toLowerCase();
  return base.startsWith('text/') || TEXT_TYPES.has(base);
}

export function inferContentType(path: string): string {
  const name = path.slice(path.lastIndexOf('/') + 1);
  let type: string | undefined;
  if (name === 'apple-developer-merchantid-domain-association') type = 'text/plain';
  else {
    const ext = EXTENSION.exec(name)?.[0].slice(1).toLowerCase();
    type = ext ? TYPES[ext] : undefined;
  }
  if (!type) return 'application/octet-stream';
  return isTextContentType(type) ? `${type}; charset=utf-8` : type;
}
