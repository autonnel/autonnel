import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import DomainFilesPanel, { formatBytes } from './DomainFilesPanel';
import type { DomainFilesListDto } from '@/contracts/site-config';
import { inferContentType } from '@/modules/site-config/domain/domain-file';

const LIST: DomainFilesListDto = {
  files: [
    { id: 'f1', path: '/ads.txt', contentType: 'text/plain; charset=utf-8', size: 12 * 1024, sha256: 'a', updatedAt: '2026-11-19T00:00:00.000Z', isText: true },
    { id: 'f2', path: '/press.png', contentType: 'image/png', size: 1.2 * 1024 * 1024 - 12 * 1024, sha256: 'b', updatedAt: '2026-11-19T00:00:00.000Z', isText: false },
    { id: 'f3', path: '/robots.txt', contentType: 'text/plain; charset=utf-8', size: 20, sha256: 'c', updatedAt: '2026-11-19T00:00:00.000Z', isText: true },
  ],
  usage: { count: 3, bytes: 1.2 * 1024 * 1024 + 20 },
  limits: { maxFileBytes: 10485760, maxFiles: 200, maxBytes: 52428800 },
  host: 'shop.com',
};

const EMPTY: DomainFilesListDto = { ...LIST, files: [], usage: { count: 0, bytes: 0 } };

let fetchMock: ReturnType<typeof vi.fn>;
const ok = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

beforeEach(() => {
  fetchMock = vi.fn(async () => ok(LIST));
  vi.stubGlobal('fetch', fetchMock);
});

describe('formatBytes', () => {
  it('formats sizes', () => {
    expect(formatBytes(20)).toBe('20 B');
    expect(formatBytes(12 * 1024)).toBe('12 KB');
    expect(formatBytes(1.2 * 1024 * 1024)).toBe('1.2 MB');
  });
});

describe('DomainFilesPanel', () => {
  it('lists files with type, size, actions and usage', async () => {
    render(<DomainFilesPanel domainId="d1" host="shop.com" noindex={false} />);
    await screen.findByText('/ads.txt');
    expect(screen.getByText('12 KB')).toBeTruthy();
    expect(screen.getByText('3 of 200 files, 1.2 MB of 50 MB')).toBeTruthy();
    const rowOf = (path: string) => screen.getByText(path).closest('tr')!;
    expect(rowOf('/ads.txt').textContent).toContain('Edit');
    expect(rowOf('/press.png').textContent).toContain('Replace');
    expect(rowOf('/press.png').textContent).not.toContain('Edit');
    const open = rowOf('/ads.txt').querySelector('a[href="https://shop.com/ads.txt"]');
    expect(open).toBeTruthy();
    expect(screen.getByText(/up to a minute/)).toBeTruthy();
  });

  it('flags robots.txt while the domain is noindex', async () => {
    render(<DomainFilesPanel domainId="d1" host="shop.com" noindex />);
    await screen.findByText('/robots.txt');
    expect(screen.getByText('Overridden while this domain is noindex')).toBeTruthy();
  });

  it('explains typical uses when empty', async () => {
    fetchMock.mockImplementation(async () => ok(EMPTY));
    render(<DomainFilesPanel domainId="d1" host="shop.com" noindex={false} />);
    const empty = await screen.findByText(/sitemap\.xml/);
    expect(empty.textContent).toMatch(/ads\.txt/);
    expect(empty.textContent).toMatch(/verification/);
  });

  it('creates a text file as JSON and shows server errors inline', async () => {
    render(<DomainFilesPanel domainId="d1" host="shop.com" noindex={false} />);
    await screen.findByText('/ads.txt');
    fetchMock.mockImplementationOnce(async () => ok({ error: 'A file already exists at /ads.txt' }, 409));
    fireEvent.click(screen.getByText('New text file'));
    fireEvent.change(screen.getByLabelText('Path'), { target: { value: '/ads.txt' } });
    fireEvent.change(screen.getByLabelText('Content'), { target: { value: 'hello' } });
    fireEvent.click(screen.getByText('Save'));
    await screen.findByText('A file already exists at /ads.txt');
    const [url, init] = fetchMock.mock.calls.at(-1)!;
    expect(url).toBe('/api/settings/domains/d1/files');
    expect(init.method).toBe('POST');
    expect(JSON.parse(init.body)).toEqual({ path: '/ads.txt', contentType: 'text/plain; charset=utf-8', content: 'hello', encoding: 'utf8' });
  });

  it('uploads as multipart with an editable prefilled path', async () => {
    render(<DomainFilesPanel domainId="d1" host="shop.com" noindex={false} />);
    await screen.findByText('/ads.txt');
    fireEvent.click(screen.getByText('Upload'));
    const file = new File([new Uint8Array([1, 2, 3])], 'logo.png', { type: 'image/png' });
    fireEvent.change(screen.getByLabelText('File'), { target: { files: [file] } });
    const path = screen.getByLabelText('Path') as HTMLInputElement;
    expect(path.value).toBe('/logo.png');
    fireEvent.change(path, { target: { value: '/.well-known/logo.png' } });
    fetchMock.mockImplementationOnce(async () => ok({ id: 'f9' }, 201));
    fireEvent.click(screen.getByText('Save'));
    await waitFor(() => expect(fetchMock.mock.calls.some(([, init]) => init?.body instanceof FormData)).toBe(true));
    const [, init] = fetchMock.mock.calls.find(([, i]) => i?.body instanceof FormData)!;
    const form = init.body as FormData;
    expect(form.get('path')).toBe('/.well-known/logo.png');
    expect((form.get('file') as File).name).toBe('logo.png');
  });
  it('fills the content type from the path and keeps a manual override until reset', async () => {
    render(<DomainFilesPanel domainId="d1" host="shop.com" noindex={false} />);
    await screen.findByText('/ads.txt');
    fireEvent.click(screen.getByText('New text file'));
    const type = screen.getByLabelText('Content type') as HTMLInputElement;
    fireEvent.change(screen.getByLabelText('Path'), { target: { value: '/sitemap.xml' } });
    expect(type.value).toBe(inferContentType('/sitemap.xml'));
    expect(screen.queryByText('Use detected type')).toBeNull();
    fireEvent.change(type, { target: { value: 'text/xml' } });
    fireEvent.change(screen.getByLabelText('Path'), { target: { value: '/sitemap-2.xml' } });
    expect(type.value).toBe('text/xml');
    fireEvent.click(screen.getByText('Use detected type'));
    expect(type.value).toBe(inferContentType('/sitemap-2.xml'));
  });

  it('keeps the stored content type when editing an existing file', async () => {
    fetchMock.mockImplementation(async (url: string) => (String(url).endsWith('/content') ? new Response('x') : ok({ ...LIST, files: [{ ...LIST.files[0], contentType: 'text/csv' }] })));
    render(<DomainFilesPanel domainId="d1" host="shop.com" noindex={false} />);
    await screen.findByText('/ads.txt');
    fireEvent.click(screen.getByText('Edit'));
    expect((screen.getByLabelText('Content type') as HTMLInputElement).value).toBe('text/csv');
    expect(screen.getByText('Use detected type')).toBeTruthy();
  });

  it('detects the upload type from the path, falling back to the picked file', async () => {
    render(<DomainFilesPanel domainId="d1" host="shop.com" noindex={false} />);
    await screen.findByText('/ads.txt');
    fireEvent.click(screen.getByText('Upload'));
    const file = new File([new Uint8Array([1])], 'logo.png', { type: 'image/png' });
    fireEvent.change(screen.getByLabelText('File'), { target: { files: [file] } });
    const type = screen.getByLabelText('Content type') as HTMLInputElement;
    expect(type.value).toBe('image/png');
    fireEvent.change(screen.getByLabelText('Path'), { target: { value: '/.well-known/logo' } });
    expect(type.value).toBe('image/png');
    fireEvent.change(screen.getByLabelText('Path'), { target: { value: '/logo.webp' } });
    expect(type.value).toBe(inferContentType('/logo.webp'));
    fetchMock.mockImplementationOnce(async () => ok({ id: 'f9' }, 201));
    fireEvent.click(screen.getByText('Save'));
    await waitFor(() => expect(fetchMock.mock.calls.some(([, init]) => init?.body instanceof FormData)).toBe(true));
    const [, init] = fetchMock.mock.calls.find(([, i]) => i?.body instanceof FormData)!;
    expect((init.body as FormData).get('contentType')).toBe(inferContentType('/logo.webp'));
  });
});
