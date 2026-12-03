import { v4 as uuidv4 } from 'uuid';
import { createS3ClientFromConfig, type SiteS3Config } from '@/lib/s3';
import { safeFetch } from '@/lib/utils/safe-url';

export type VerifyStorageResult =
  | { ok: true; detail: { uploadedKey: string; fetched: boolean; url: string | null } }
  | { ok: false; error: string };

export async function verifyStorageConfig(
  config: SiteS3Config,
  staticBase: string,
): Promise<VerifyStorageResult> {
  const { client } = createS3ClientFromConfig(config);
  const expected = `autonnel-verify-${Date.now()}`;
  const key = `.autonnel-verify/${uuidv4()}.txt`;

  try {
    await client.putObject(key, new TextEncoder().encode(expected), 'text/plain', 'public, max-age=60');
  } catch (err) {
    return { ok: false, error: `S3 upload failed: ${err instanceof Error ? err.message : 'unknown error'}` };
  }

  let fetched = false;
  let url: string | null = null;
  if (staticBase) {
    url = `${staticBase}/${key}`;
    try {
      const res = await safeFetch(url, { method: 'GET', maxBytes: 1024, timeoutMs: 10_000 });
      if (!res.ok) {
        await client.deleteObject(key).catch(() => {});
        return { ok: false, error: `Static domain fetch failed: HTTP ${res.status} (${url})` };
      }
      const text = await res.text();
      if (text.trim() !== expected) {
        await client.deleteObject(key).catch(() => {});
        return {
          ok: false,
          error: `Static domain returned unexpected body - confirm the domain points at the bucket (${url})`,
        };
      }
      fetched = true;
    } catch (err) {
      await client.deleteObject(key).catch(() => {});
      return { ok: false, error: `Static domain fetch failed: ${err instanceof Error ? err.message : 'unknown error'}` };
    }
  }

  await client.deleteObject(key).catch(() => {});
  return { ok: true, detail: { uploadedKey: key, fetched, url } };
}
