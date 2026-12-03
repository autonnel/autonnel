// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import React from 'react';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import AuditLogPanel from './AuditLogPanel';

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

const entry = (over: Record<string, unknown> = {}) => ({
  id: 'a1',
  seq: '1',
  occurredAt: '2026-12-01T10:00:00.000Z',
  actorKind: 'mcp',
  actorUserId: 'u1',
  apiKeyId: 'k1',
  agentActionId: null,
  actorLabel: 'Bot key (Ann)',
  ip: '1.2.3.4',
  userAgent: 'curl/8',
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
});

let fetchMock: ReturnType<typeof vi.fn>;
let pages: Array<{ rows: unknown[]; nextCursor: string | null }>;

beforeEach(() => {
  vi.restoreAllMocks();
  pages = [{ rows: [entry()], nextCursor: null }];
  fetchMock = vi.fn(async () => json({ ...(pages.shift() ?? { rows: [], nextCursor: null }), range: { from: 'x', to: 'y' } }));
  global.fetch = fetchMock as unknown as typeof fetch;
  window.history.replaceState(null, '', '/settings/audit-log');
});
afterEach(cleanup);

const props = {
  timezone: 'UTC',
  actors: { users: [{ id: 'u1', label: 'Ann' }], keys: [{ id: 'k1', label: 'Bot key' }] },
  initialQuery: {},
};

const lastUrl = () => new URL(String(fetchMock.mock.calls[fetchMock.mock.calls.length - 1][0]), 'http://x');

describe('AuditLogPanel', () => {
  it('loads the last 7 days and renders the row with channel badge and entity link', async () => {
    render(<AuditLogPanel {...props} />);
    expect(await screen.findByText('Changed slug of Landing')).toBeTruthy();
    expect(lastUrl().pathname).toBe('/api/audit-log');
    expect(lastUrl().searchParams.get('range')).toBe('7d');
    expect(screen.getByText('MCP')).toBeTruthy();
    expect(screen.getByText('Bot key (Ann)')).toBeTruthy();
    expect(screen.getByRole('link', { name: 'Landing' }).getAttribute('href')).toBe('/page/p1');
  });

  it('expands an entry to its changes, pages and request details', async () => {
    render(<AuditLogPanel {...props} />);
    fireEvent.click(await screen.findByRole('button', { name: /details for changed slug of landing/i }));
    const region = screen.getByRole('region', { name: /details/i });
    expect(within(region).getByText('slug')).toBeTruthy();
    expect(within(region).getByText('old')).toBeTruthy();
    expect(within(region).getByText('new')).toBeTruthy();
    expect(within(region).getByText('https://shop.test/old')).toBeTruthy();
    expect(within(region).getByText('12')).toBeTruthy();
    expect(within(region).getByText('/api/mcp')).toBeTruthy();
    expect(within(region).getByText('1.2.3.4')).toBeTruthy();
  });

  it('applies the initial entity filter and maps the actor choice to query params', async () => {
    render(<AuditLogPanel {...props} initialQuery={{ entityType: 'page', entityId: 'p1', range: '365d' }} />);
    await screen.findByText('Changed slug of Landing');
    expect(lastUrl().searchParams.get('entityId')).toBe('p1');
    expect(lastUrl().searchParams.get('range')).toBe('365d');
    fireEvent.change(screen.getByLabelText('Actor'), { target: { value: 'key:k1' } });
    await waitFor(() => expect(lastUrl().searchParams.get('apiKeyId')).toBe('k1'));
    expect(lastUrl().searchParams.get('entityType')).toBe('page');
    fireEvent.change(screen.getByLabelText('Actor'), { target: { value: 'kind:agent' } });
    await waitFor(() => expect(lastUrl().searchParams.get('actorKind')).toBe('agent'));
    expect(lastUrl().searchParams.get('apiKeyId')).toBeNull();
    const exportLink = screen.getByRole('link', { name: /export csv/i }).getAttribute('href')!;
    expect(exportLink).toMatch(/^\/api\/audit-log\/export\?/);
    expect(exportLink).toContain('actorKind=agent');
    expect(exportLink).toContain('entityId=p1');
    expect(window.location.search).toContain('actorKind=agent');
  });

  it('loads older entries with the cursor', async () => {
    pages = [
      { rows: [entry()], nextCursor: 'c2' },
      { rows: [entry({ id: 'a2', summary: 'Published Landing', action: 'page.published' })], nextCursor: null },
    ];
    render(<AuditLogPanel {...props} />);
    fireEvent.click(await screen.findByRole('button', { name: /load older/i }));
    expect(await screen.findByText('Published Landing')).toBeTruthy();
    expect(screen.getByText('Changed slug of Landing')).toBeTruthy();
    expect(lastUrl().searchParams.get('cursor')).toBe('c2');
    expect(screen.queryByRole('button', { name: /load older/i })).toBeNull();
  });

  it('shows the API error', async () => {
    fetchMock.mockResolvedValueOnce(json({ error: 'to is before from' }, 400));
    render(<AuditLogPanel {...props} />);
    expect((await screen.findByRole('alert')).textContent).toContain('to is before from');
  });

  describe('export', () => {
    const csv = (truncated: boolean) =>
      new Response('\ufeffTime (UTC)\r\n', {
        headers: {
          'content-type': 'text/csv; charset=utf-8',
          'content-disposition': 'attachment; filename="audit-log-x.csv"',
          ...(truncated ? { 'x-audit-export-truncated': 'true' } : {}),
        },
      });
    let clicked: string[];
    beforeEach(() => {
      clicked = [];
      URL.createObjectURL = vi.fn(() => 'blob:csv');
      URL.revokeObjectURL = vi.fn();
      vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (this: HTMLAnchorElement) {
        clicked.push(this.download);
      });
    });

    it('says when the export was cut at 10,000 entries', async () => {
      render(<AuditLogPanel {...props} />);
      await screen.findByText('Changed slug of Landing');
      fetchMock.mockResolvedValueOnce(csv(true));
      fireEvent.click(screen.getByRole('link', { name: /export csv/i }));
      expect(
        (await screen.findByText('Export limited to the newest 10,000 entries. Narrow the filters to export the rest.')).textContent,
      ).toBeTruthy();
      expect(lastUrl().pathname).toBe('/api/audit-log/export');
      expect(clicked).toEqual(['audit-log-x.csv']);
    });

    it('no notice for a complete export', async () => {
      render(<AuditLogPanel {...props} />);
      await screen.findByText('Changed slug of Landing');
      fetchMock.mockResolvedValueOnce(csv(false));
      fireEvent.click(screen.getByRole('link', { name: /export csv/i }));
      await waitFor(() => expect(clicked).toEqual(['audit-log-x.csv']));
      expect(screen.queryByText(/export limited/i)).toBeNull();
    });
  });
});
