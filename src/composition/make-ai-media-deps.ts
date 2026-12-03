import { getTenantPrisma } from '@/modules/platform/infra/prisma-tenant-extension';
import { getBasePrisma } from '@/lib/db';
import { OutboxEventPublisher } from '@/modules/platform/infra/outbox-event-publisher';
import { getStorageContext, getStorageContextByPage } from '@/lib/config/storage';
import { StorageNotConfiguredError } from '@/lib/s3';
import { NormalizeAndStoreService } from '@/modules/ai-media/application/normalize-and-store-service';
import { R2ObjectStorageAdapter } from '@/modules/ai-media/infra/storage/r2-object-storage-adapter';
import { PrismaMediaAssetRepository } from '@/modules/ai-media/infra/prisma/prisma-media-asset-repository';
import { TenantId } from '@/modules/shared-kernel/tenant-id';
import { makeEnvelope } from '@/modules/shared-kernel/event-envelope';
import { getCurrentTenantId } from '@/lib/tenant/context';
import type { R2Config } from '@/modules/ai-media/infra/storage/r2-object-storage-adapter';
import type { EventPublisherPort } from '@/modules/ai-media/application/ports/outbound';

export class PageNotFoundError extends Error {
  constructor(pageId: string) {
    super(`page not found: ${pageId}`);
    this.name = 'PageNotFoundError';
  }
}

// Fails here rather than letting blank credentials reach the PUT, where the failure reads as a
// generic upload fault instead of "storage was never configured".
async function resolveR2(pageId: string | undefined): Promise<R2Config> {
  const ctx = pageId ? await getStorageContextByPage(pageId) : await getStorageContext();
  if (!ctx) throw new PageNotFoundError(pageId ?? '');
  if (!ctx.s3Config) throw new StorageNotConfiguredError();
  return {
    endpoint: ctx.s3Config.endpoint,
    bucket: ctx.s3Config.bucket,
    accessKeyId: ctx.s3Config.accessKeyId,
    secretAccessKey: ctx.s3Config.secretAccessKey,
    publicBaseUrl: ctx.staticBase,
    region: ctx.s3Config.region,
    keyPrefix: ctx.s3Config.keyPrefix ?? '',
  };
}

export interface UploadMediaInput {
  bytes: Uint8Array;
  contentType: string;
  width?: number;
  height?: number;
  durationSeconds?: number;
}

export interface AiMediaUploadPort {
  store(input: UploadMediaInput): Promise<{ assetId: string; url: string }>;
}

export async function makeAiMediaUpload(
  _ctx: { locals?: unknown },
  opts: { pageId?: string } = {},
): Promise<AiMediaUploadPort> {
  const base = getBasePrisma();
  const events = new OutboxEventPublisher(base) as unknown as EventPublisherPort;
  const storage = new R2ObjectStorageAdapter(await resolveR2(opts.pageId));
  const assetRepo = new PrismaMediaAssetRepository(getTenantPrisma() as never);
  const store = new NormalizeAndStoreService({
    storage,
    assetRepo,
    events: {
      async publish(event) {
        await events.publish(makeEnvelope(event.name, getCurrentTenantId(), event.payload));
      },
    },
    tenantId: () => TenantId.of(getCurrentTenantId()),
    idGen: () => crypto.randomUUID(),
  });
  return {
    async store(input) {
      const assetId = await store.store({
        jobId: 'upload',
        provider: 'upload',
        modelId: 'upload',
        promptHash: 'upload',
        output: {
          bytes: input.bytes,
          contentType: input.contentType,
          width: input.width,
          height: input.height,
          durationSeconds: input.durationSeconds,
        },
      });
      const asset = await assetRepo.findById(assetId);
      const url = asset ? storage.publicUrl(asset.storageKey) : '';
      return { assetId, url };
    },
  };
}
