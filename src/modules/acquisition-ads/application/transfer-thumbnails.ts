import type { AdCreativeRepositoryPort } from './ports/outbound';

export const THUMBNAIL_BUDGET_MS = 20_000;
export const THUMBNAIL_MAX_PER_SWEEP = 60;
export const THUMBNAIL_CONCURRENCY = 4;
const MAX_TIMER_MS = 2_147_483_647;

interface LoggerLike {
  warn(msg: string, meta?: Record<string, unknown>): void;
}

export interface ThumbnailDeps {
  creativeRepo: Pick<AdCreativeRepositoryPort, 'listThumbnailCandidates' | 'saveThumbnail'>;
  // null when site storage is not configured
  uploadThumbnail: ((sourceUrl: string, connectionId: string) => Promise<string>) | null;
  now(): number;
  logger: LoggerLike;
}

export interface ThumbnailTransferResult {
  uploaded: number;
  failed: number;
  skipped: number;
}

export async function transferThumbnails(
  deps: ThumbnailDeps,
  spent: Array<{ creativeId: string; spendMinor: number }>,
  opts: { budgetMs?: number; max?: number } = {},
): Promise<ThumbnailTransferResult> {
  const upload = deps.uploadThumbnail;
  if (!upload) return { uploaded: 0, failed: 0, skipped: spent.length };

  const budgetMs = opts.budgetMs ?? THUMBNAIL_BUDGET_MS;
  const max = opts.max ?? THUMBNAIL_MAX_PER_SWEEP;
  const startedAt = deps.now();

  const spendById = new Map<string, number>();
  for (const s of spent) spendById.set(s.creativeId, (spendById.get(s.creativeId) ?? 0) + s.spendMinor);

  const candidates = await deps.creativeRepo.listThumbnailCandidates({ creativeIds: [...spendById.keys()] });
  candidates.sort((a, b) => (spendById.get(b.id) ?? 0) - (spendById.get(a.id) ?? 0));
  const queue = candidates.slice(0, max);

  let uploaded = 0;
  let failed = 0;
  // Set once the budget is gone: uploads still in flight are abandoned, and their late outcome
  // is ignored (no saveThumbnail, no counters). The only residue is an unreferenced bucket object.
  let closed = false;
  for (let i = 0; i < queue.length; i += THUMBNAIL_CONCURRENCY) {
    const remaining = budgetMs - (deps.now() - startedAt);
    if (remaining <= 0) break;
    const batch = queue.slice(i, i + THUMBNAIL_CONCURRENCY);
    const work = Promise.all(
      batch.map(async (c) => {
        try {
          const key = await upload(c.thumbnailSourceUrl, c.connectionId);
          if (closed) return;
          await deps.creativeRepo.saveThumbnail(c.id, key, c.creativeExternalId);
          if (!closed) uploaded += 1;
        } catch (error) {
          if (closed) return;
          failed += 1;
          deps.logger.warn('ads.insights thumbnail transfer failed for one ad', {
            connectionId: c.connectionId,
            adId: c.externalAdId,
            error,
          });
        }
      }),
    ).then(() => true);
    // setTimeout clamps delays above 2^31-1 ms (Infinity included) to 1 ms, so an unbounded
    // budget must not arm a timer at all.
    let timer: ReturnType<typeof setTimeout> | undefined;
    const finished = remaining > MAX_TIMER_MS
      ? await work
      : await Promise.race([work, new Promise<false>((resolve) => { timer = setTimeout(() => resolve(false), remaining); })]);
    clearTimeout(timer);
    if (!finished) {
      closed = true;
      break;
    }
  }
  return { uploaded, failed, skipped: candidates.length - uploaded - failed };
}
