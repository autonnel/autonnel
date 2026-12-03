import { describe, it, expect, vi, beforeEach } from 'vitest';

const m = vi.hoisted(() => ({
  put: vi.fn(),
  del: vi.fn(),
  fetch: vi.fn(),
  body: '',
}));

vi.mock('@/lib/s3', () => ({
  createS3ClientFromConfig: () => ({ client: { putObject: m.put, deleteObject: m.del } }),
}));
vi.mock('@/lib/utils/safe-url', () => ({ safeFetch: m.fetch }));

import { verifyStorageConfig } from './verify-storage';

const cfg = { endpoint: 'e', region: 'auto', bucket: 'b', accessKeyId: 'k', secretAccessKey: 's' };

beforeEach(() => {
  m.put.mockReset().mockResolvedValue(undefined);
  m.del.mockReset().mockResolvedValue(undefined);
  m.fetch.mockReset();
});

describe('verifyStorageConfig', () => {
  it('skips the fetch without a static base', async () => {
    const r = await verifyStorageConfig(cfg, '');
    expect(r.ok && r.detail.fetched).toBe(false);
    expect(m.fetch).not.toHaveBeenCalled();
    expect(m.del).toHaveBeenCalled();
  });

  it('fails when upload fails', async () => {
    m.put.mockRejectedValue(new Error('denied'));
    expect(await verifyStorageConfig(cfg, '')).toEqual({ ok: false, error: 'S3 upload failed: denied' });
  });

  it('verifies the uploaded body through the static base', async () => {
    m.put.mockImplementation(async (_k: string, b: Uint8Array) => {
      m.body = new TextDecoder().decode(b);
    });
    m.fetch.mockImplementation(async () => ({ ok: true, text: async () => m.body }));
    const r = await verifyStorageConfig(cfg, 'https://static.a.com');
    expect(r.ok && r.detail.fetched).toBe(true);
    expect(m.fetch.mock.calls[0][0]).toMatch(/^https:\/\/static\.a\.com\/\.autonnel-verify\//);
  });

  it('rejects an unexpected body and cleans up', async () => {
    m.fetch.mockResolvedValue({ ok: true, text: async () => 'other' });
    const r = await verifyStorageConfig(cfg, 'https://static.a.com');
    expect(r.ok).toBe(false);
    expect(m.del).toHaveBeenCalled();
  });

  it('reports http failures', async () => {
    m.fetch.mockResolvedValue({ ok: false, status: 404 });
    const r = await verifyStorageConfig(cfg, 'https://static.a.com');
    expect(!r.ok && r.error).toContain('HTTP 404');
  });
});
