import { describe, it, expect, vi, afterEach } from 'vitest';
import { EdgeS3Client } from './s3';

const config = { endpoint: 'https://s3.example.com', region: 'auto', bucket: 'b', accessKeyId: 'k', secretAccessKey: 's', keyPrefix: 't1/' };

function stubFetch() {
  const urls: string[] = [];
  vi.stubGlobal('fetch', vi.fn(async (input: Request | string) => {
    urls.push(typeof input === 'string' ? input : input.url);
    return new Response('');
  }));
  return urls;
}

afterEach(() => vi.unstubAllGlobals());

describe('EdgeS3Client key prefix', () => {
  it('writes under the prefix, also for names with spaces and dots', async () => {
    const urls = stubFetch();
    const s3 = new EdgeS3Client(config);
    await s3.putObject('uploads/my photo..v2.png', 'x', 'image/png');
    expect(new URL(urls[0]!).pathname).toBe('/b/t1/uploads/my%20photo..v2.png');
  });

  it.each([
    'uploads/../../t2/a.png',
    'uploads/id./%2e%2e/%2e%2e/%2E%2e/t2/a.png',
    'uploads\\..\\..\\t2\\a.png',
  ])('refuses %s', async (key) => {
    const urls = stubFetch();
    const s3 = new EdgeS3Client(config);
    await expect(s3.putObject(key, 'x', 'image/png')).rejects.toThrow('Invalid object key');
    await expect(s3.getObject(key)).rejects.toThrow('Invalid object key');
    await expect(s3.deleteObject(key)).rejects.toThrow('Invalid object key');
    await expect(s3.getSignedDownloadUrl(key)).rejects.toThrow('Invalid object key');
    expect(urls).toEqual([]);
  });

  it('cannot leave the bucket without a prefix', async () => {
    stubFetch();
    await expect(new EdgeS3Client({ ...config, keyPrefix: undefined }).putObject('../other/a', 'x', 'text/plain')).rejects.toThrow('Invalid object key');
  });
});
