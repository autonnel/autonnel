import type { AuditChange, AuditEntryView, AuditValue } from './types';

export const AUDIT_CSV_HEADER = [
  'Time (UTC)',
  'Channel',
  'Actor',
  'Action',
  'Entity type',
  'Entity ID',
  'Entity',
  'Summary',
  'Changes',
  'Pages',
  'IP',
  'Request path',
  'Seq',
] as const;

// Spreadsheets run cells starting with these as formulas.
const FORMULA_START = /^[=+\-@\t\r]/;

export function csvCell(value: string | number | null | undefined): string {
  if (value === null || value === undefined) return '';
  let text = String(value);
  if (typeof value === 'string' && FORMULA_START.test(text)) text = `'${text}`;
  return /[",\r\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

const show = (v: AuditValue) => (v === null ? '(none)' : String(v));
const changesText = (changes: AuditChange[] | null) =>
  (changes ?? []).map((c) => `${c.field}: ${show(c.before)} -> ${show(c.after)}`).join('; ');
const pagesText = (row: AuditEntryView) =>
  (row.context?.pages ?? [])
    .map((p) => `${p.url ?? p.pageId} (${p.visits3d} sessions, ${p.adVisits3d} from ads, 3 days)`)
    .join('; ');

export function auditCsv(rows: AuditEntryView[]): string {
  const lines = [AUDIT_CSV_HEADER.join(',')];
  for (const r of rows) {
    lines.push(
      [
        r.occurredAt,
        r.actorKind,
        r.actorLabel,
        r.action,
        r.entityType,
        r.entityId,
        r.entityLabel,
        r.summary,
        changesText(r.changes),
        pagesText(r),
        r.ip,
        r.requestPath,
        r.seq,
      ]
        .map(csvCell)
        .join(','),
    );
  }
  return `\uFEFF${lines.join('\r\n')}\r\n`;
}

export function auditCsvFilename(from: Date, to: Date): string {
  return `audit-log-${from.toISOString().slice(0, 10)}-to-${to.toISOString().slice(0, 10)}.csv`;
}
