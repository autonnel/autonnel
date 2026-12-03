
export type Tone = 'ok' | 'warn' | 'bad' | 'muted' | 'default';

export function statusBadgeClasses(tone: Tone): string {
  switch (tone) {
    case 'ok':   return 'bg-ds-okBg border-ds-okBorder text-ds-okText';
    case 'warn': return 'bg-ds-warnBg border-ds-warnBorder text-ds-warnText';
    case 'bad':  return 'bg-ds-badBg border-ds-badBorder text-ds-badText';
    case 'muted': return 'bg-ds-surface2 border-ds-line text-ds-muted';
    default:     return 'bg-ds-surface2 border-ds-line text-ds-slate';
  }
}

export function httpStatusTone(status: number | null | undefined): Tone {
  if (status == null) return 'muted';
  if (status >= 500) return 'bad';
  if (status >= 400) return 'warn';
  if (status >= 200 && status < 300) return 'ok';
  return 'default';
}

export interface SystemInfo {
  version: string;
  runtime: 'node' | 'cloudflare' | 'unknown';
  runtimeLabel: string;
  dbProvider: string;
  dbConnected: boolean;
  totalPages: number;
  totalFunnels: number;
  totalUsers: number;
  totalOrders: number;
}

export function describeRuntime(isCloudflare: boolean): { runtime: SystemInfo['runtime']; runtimeLabel: string } {
  if (isCloudflare) return { runtime: 'cloudflare', runtimeLabel: 'Cloudflare Workers' };
  if (typeof process !== 'undefined' && process.versions?.node) {
    return { runtime: 'node', runtimeLabel: `Node ${process.versions.node}` };
  }
  return { runtime: 'unknown', runtimeLabel: 'Unknown runtime' };
}

export function maskDbUrl(url: string | null | undefined): string {
  if (!url) return 'not configured';
  try {
    const u = new URL(url);
    const proto = u.protocol.replace(':', '');
    const host = u.hostname || 'localhost';
    const port = u.port ? `:${u.port}` : '';
    const db = u.pathname.replace(/^\//, '');
    return `${proto}://${host}${port}/${db}`;
  } catch {
    return 'configured';
  }
}

export function describeDbProvider(url: string | null | undefined): string {
  if (!url) return 'unknown';
  if (url.startsWith('postgresql://') || url.startsWith('postgres://')) return 'PostgreSQL';
  if (url.startsWith('mysql://')) return 'MySQL';
  if (url.startsWith('sqlite:') || url.startsWith('file:')) return 'SQLite';
  return 'unknown';
}

export interface ApiKeyView {
  id: string;
  name: string;
  maskedKey: string;
  writeAccess: boolean;
  isActive: boolean;
  expiresAt: Date | string | null;
  createdAt: Date | string;
}

export function maskApiKey(key: string): string {
  if (!key) return '';
  if (key.length <= 10) return key;
  return `${key.slice(0, 6)}…${key.slice(-4)}`;
}

export function apiKeyExpiryTone(expiresAt: Date | string | null | undefined, now: Date = new Date()): Tone {
  if (!expiresAt) return 'muted';
  const ts = expiresAt instanceof Date ? expiresAt.getTime() : new Date(expiresAt).getTime();
  if (!isFinite(ts)) return 'muted';
  const diffMs = ts - now.getTime();
  if (diffMs < 0) return 'bad';
  const sevenDaysMs = 7 * 24 * 60 * 60 * 1000;
  if (diffMs < sevenDaysMs) return 'warn';
  return 'ok';
}

export interface LogRow {
  id: string;
  provider: string;
  method: string;
  endpoint: string;
  statusCode: number | null;
  durationMs: number | null;
  errorMessage: string | null;
  createdAt: Date;
  orderId: string | null;
}

export function formatDuration(ms: number | null | undefined): string {
  if (ms == null || !isFinite(ms)) return '—';
  if (ms < 1000) return `${Math.round(ms)} ms`;
  return `${(ms / 1000).toFixed(2)} s`;
}

export function formatNumber(n: number): string {
  if (!isFinite(n)) return '0';
  return Math.round(n).toString().replace(/\B(?=(\d{3})+(?!\d))/g, ',');
}
