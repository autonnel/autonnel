import { AwsClient } from 'aws4fetch';
import { bucketBaseUrl, objectUrl } from '@/lib/adapters/storage/s3';
import type { ObjectStoragePort } from '../../application/ports/outbound';
import type { StorageKey } from '../../domain/value-objects/storage-key';

export interface R2Config {
  endpoint: string;
  bucket: string;
  accessKeyId: string;
  secretAccessKey: string;
  publicBaseUrl: string;
  region?: string;
  keyPrefix?: string;
}

export class R2ObjectStorageAdapter implements ObjectStoragePort {
  private readonly client: AwsClient;
  constructor(private readonly cfg: R2Config) {
    this.client = new AwsClient({ accessKeyId: cfg.accessKeyId, secretAccessKey: cfg.secretAccessKey, region: cfg.region || 'auto', service: 's3' });
  }

  // Same convention as EdgeS3Client site uploads: the prefix is on the object, not in the URL.
  async put(key: StorageKey, bytes: Uint8Array, contentType: string): Promise<void> {
    const url = objectUrl(bucketBaseUrl(this.cfg.endpoint, this.cfg.bucket), this.cfg.keyPrefix ?? '', key.value);
    const res = await this.client.fetch(url, { method: 'PUT', body: bytes as BodyInit, headers: { 'content-type': contentType } });
    if (!res.ok) throw new Error(`R2 put failed: ${res.status}`);
  }

  publicUrl(key: StorageKey): string {
    return `${this.cfg.publicBaseUrl}/${key.value}`;
  }
}
