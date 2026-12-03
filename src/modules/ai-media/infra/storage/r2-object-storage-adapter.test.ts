import { describe, it, expect, vi, beforeEach } from 'vitest';

const fetches = vi.hoisted(() => [] as string[]);
vi.mock('aws4fetch', () => ({
  AwsClient: class {
    async fetch(url: string) {
      fetches.push(url);
      return new Response(null, { status: 200 });
    }
  },
}));

import { R2ObjectStorageAdapter } from './r2-object-storage-adapter';
import { StorageKey } from '../../domain/value-objects/storage-key';

const cfg = { endpoint: 'https://r2.example.com', bucket: 'media', accessKeyId: 'k', secretAccessKey: 's' };
const key = StorageKey.fromRaw('tenant/t1/media/a1.png');

beforeEach(() => {
  fetches.length = 0;
});

describe('R2ObjectStorageAdapter', () => {
  it('writes under keyPrefix and serves the unprefixed key from the static base, like site uploads', async () => {
    const a = new R2ObjectStorageAdapter({ ...cfg, publicBaseUrl: 'https://static.example.com', keyPrefix: 'bx/' });
    await a.put(key, new Uint8Array([1]), 'image/png');
    expect(fetches).toEqual(['https://r2.example.com/media/bx/tenant/t1/media/a1.png']);
    expect(a.publicUrl(key)).toBe('https://static.example.com/tenant/t1/media/a1.png');
  });

  it('writes at the bucket root without a prefix and falls back to a relative URL', async () => {
    const a = new R2ObjectStorageAdapter({ ...cfg, publicBaseUrl: '' });
    await a.put(key, new Uint8Array([1]), 'image/png');
    expect(fetches).toEqual(['https://r2.example.com/media/tenant/t1/media/a1.png']);
    expect(a.publicUrl(key)).toBe('/tenant/t1/media/a1.png');
  });
});
