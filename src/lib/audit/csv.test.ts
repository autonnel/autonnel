import { describe, expect, it } from 'vitest';
import { AUDIT_CSV_HEADER, auditCsv, auditCsvFilename, csvCell } from './csv';
import type { AuditEntryView } from './types';

function row(over: Partial<AuditEntryView> = {}): AuditEntryView {
  return {
    id: 'a1',
    seq: '7',
    occurredAt: '2026-12-01T10:00:00.000Z',
    actorKind: 'mcp',
    actorUserId: 'u1',
    apiKeyId: 'k1',
    agentActionId: null,
    actorLabel: 'Bot key (Ann)',
    ip: '1.2.3.4',
    userAgent: 'curl',
    action: 'page.slug_changed',
    entityType: 'page',
    entityId: 'p1',
    entityLabel: 'Landing',
    summary: 'Changed slug of Landing',
    changes: [{ field: 'slug', before: 'old', after: 'new' }],
    context: {
      scoped: true,
      funnelIds: ['f1'],
      pages: [{ pageId: 'p1', url: 'https://shop.test/old', funnelId: 'f1', visits3d: 12, adVisits3d: 3 }],
    },
    requestPath: '/api/mcp',
    ...over,
  };
}

describe('csvCell', () => {
  it('quotes commas, quotes and newlines', () => {
    expect(csvCell('plain')).toBe('plain');
    expect(csvCell('a,b')).toBe('"a,b"');
    expect(csvCell('say "hi"')).toBe('"say ""hi"""');
    expect(csvCell('line1\nline2')).toBe('"line1\nline2"');
    expect(csvCell('cr\rx')).toBe('"cr\rx"');
  });

  it('neutralises spreadsheet formulas', () => {
    expect(csvCell('=HYPERLINK("x")')).toBe(`"'=HYPERLINK(""x"")"`);
    expect(csvCell('+1')).toBe("'+1");
    expect(csvCell('-2')).toBe("'-2");
    expect(csvCell('@SUM(A1)')).toBe("'@SUM(A1)");
    expect(csvCell('\t=1')).toBe("'\t=1");
  });

  it('renders null and numbers', () => {
    expect(csvCell(null)).toBe('');
    expect(csvCell(undefined)).toBe('');
    expect(csvCell(42)).toBe('42');
  });
});

describe('auditCsv', () => {
  it('starts with a BOM and the header, one line per row', () => {
    const csv = auditCsv([row(), row({ id: 'a2', summary: '=cmd' })]);
    expect(csv.startsWith('\uFEFF')).toBe(true);
    const lines = csv.slice(1).split('\r\n');
    expect(lines[0]).toBe(AUDIT_CSV_HEADER.join(','));
    expect(lines[0]).toBe(
      'Time (UTC),Channel,Actor,Action,Entity type,Entity ID,Entity,Summary,Changes,Pages,IP,Request path,Seq',
    );
    expect(lines).toHaveLength(4);
    expect(lines[3]).toBe('');
    expect(lines[1]).toContain('2026-12-01T10:00:00.000Z,mcp,Bot key (Ann),page.slug_changed,page,p1,Landing');
    expect(lines[1]).toContain('slug: old -> new');
    expect(lines[1]).toContain('https://shop.test/old (12 sessions');
    expect(lines[2]).toContain(",'=cmd,");
  });

  it('header only for no rows', () => {
    expect(auditCsv([])).toBe(`\uFEFF${AUDIT_CSV_HEADER.join(',')}\r\n`);
  });
});

describe('auditCsvFilename', () => {
  it('names the date range', () => {
    expect(auditCsvFilename(new Date('2026-11-25T12:00:00Z'), new Date('2026-12-02T12:00:00Z'))).toBe(
      'audit-log-2026-11-25-to-2026-12-02.csv',
    );
  });
});
