import { describe, it, expect, vi } from 'vitest';
import { transferThumbnails } from './transfer-thumbnails';

function cand(id: string, over: Record<string, unknown> = {}) {
  return { id, connectionId: 'conn-1', externalAdId: `ad-${id}`, creativeExternalId: `cr-${id}`, thumbnailSourceUrl: `https://cdn/${id}.jpg`, ...over };
}

function setup(candidates: ReturnType<typeof cand>[], over: Record<string, unknown> = {}) {
  const creativeRepo = {
    listThumbnailCandidates: vi.fn(async () => [...candidates]),
    saveThumbnail: vi.fn(async () => {}),
  };
  const uploadThumbnail = vi.fn(async (src: string) => `ad-creatives/conn-1/${src.split('/').pop()}`);
  const logger = { warn: vi.fn() };
  return { deps: { creativeRepo, uploadThumbnail, now: () => 0, logger, ...over }, creativeRepo, uploadThumbnail, logger };
}

describe('transferThumbnails', () => {
  it('skips everything and never touches the repo when storage is not configured', async () => {
    const s = setup([], { uploadThumbnail: null });
    const r = await transferThumbnails(s.deps as never, [{ creativeId: 'a', spendMinor: 1 }, { creativeId: 'b', spendMinor: 2 }]);
    expect(r).toEqual({ uploaded: 0, failed: 0, skipped: 2 });
    expect(s.creativeRepo.listThumbnailCandidates).not.toHaveBeenCalled();
  });

  it('uploads the highest summed spend first and honours max', async () => {
    const s = setup([cand('a'), cand('b'), cand('c')]);
    const r = await transferThumbnails(
      s.deps as never,
      [{ creativeId: 'a', spendMinor: 10 }, { creativeId: 'b', spendMinor: 100 }, { creativeId: 'c', spendMinor: 30 }, { creativeId: 'c', spendMinor: 30 }],
      { max: 2 },
    );
    expect(s.uploadThumbnail.mock.calls.map((c) => c[0]).sort()).toEqual(['https://cdn/b.jpg', 'https://cdn/c.jpg']);
    expect(r).toEqual({ uploaded: 2, failed: 0, skipped: 1 });
  });

  it('saves the returned key together with the creative id', async () => {
    const s = setup([cand('a')]);
    await transferThumbnails(s.deps as never, [{ creativeId: 'a', spendMinor: 1 }]);
    expect(s.creativeRepo.saveThumbnail).toHaveBeenCalledWith('a', 'ad-creatives/conn-1/a.jpg', 'cr-a');
  });

  it('logs a failed upload and still saves the others', async () => {
    const s = setup([cand('a'), cand('b')]);
    s.uploadThumbnail.mockImplementation(async (src: string) => {
      if (src.includes('/a.')) throw new Error('nope');
      return 'k-b';
    });
    const r = await transferThumbnails(s.deps as never, [{ creativeId: 'a', spendMinor: 2 }, { creativeId: 'b', spendMinor: 1 }]);
    expect(r).toEqual({ uploaded: 1, failed: 1, skipped: 0 });
    expect(s.logger.warn).toHaveBeenCalledWith(expect.any(String), { connectionId: 'conn-1', adId: 'ad-a', error: expect.any(Error) });
    expect(s.creativeRepo.saveThumbnail).toHaveBeenCalledWith('b', 'k-b', 'cr-b');
  });

  it('stops after the budget is spent and counts the rest as skipped', async () => {
    const ids = ['a', 'b', 'c', 'd', 'e', 'f'];
    let t = 0;
    const s = setup(ids.map((i) => cand(i)), { now: () => t });
    s.uploadThumbnail.mockImplementation(async (src: string) => {
      t += 30_000;
      return `k-${src}`;
    });
    const r = await transferThumbnails(s.deps as never, ids.map((creativeId) => ({ creativeId, spendMinor: 1 })), { budgetMs: 20_000 });
    expect(r).toEqual({ uploaded: 4, failed: 0, skipped: 2 });
  });

  it('resolves within the budget when an upload never settles and counts it as skipped', async () => {
    const s = setup([cand('a'), cand('b')], { now: () => Date.now() });
    s.uploadThumbnail.mockImplementation((src: string) => (src.includes('/a.') ? new Promise<string>(() => {}) : Promise.resolve('k-b')));
    const r = await transferThumbnails(s.deps as never, [{ creativeId: 'a', spendMinor: 1 }, { creativeId: 'b', spendMinor: 1 }], { budgetMs: 50 });
    expect(r).toEqual({ uploaded: 1, failed: 0, skipped: 1 });
    expect(s.creativeRepo.saveThumbnail).toHaveBeenCalledTimes(1);
  });

  it('ignores an upload that finishes after the deadline', async () => {
    const s = setup([cand('a')], { now: () => Date.now() });
    let finish!: (k: string) => void;
    s.uploadThumbnail.mockImplementation(() => new Promise<string>((res) => (finish = res)));
    const r = await transferThumbnails(s.deps as never, [{ creativeId: 'a', spendMinor: 1 }], { budgetMs: 30 });
    finish('late');
    await new Promise((res) => setTimeout(res, 10));
    expect(r).toEqual({ uploaded: 0, failed: 0, skipped: 1 });
    expect(s.creativeRepo.saveThumbnail).not.toHaveBeenCalled();
  });

  it('waits for slow uploads when the budget is unbounded', async () => {
    const s = setup([cand('a'), cand('b')]);
    s.uploadThumbnail.mockImplementation((src: string) => new Promise((resolve) => setTimeout(() => resolve(`k-${src}`), 20)));
    const r = await transferThumbnails(s.deps as never, [{ creativeId: 'a', spendMinor: 2 }, { creativeId: 'b', spendMinor: 1 }], { budgetMs: Infinity, max: Infinity });
    expect(r).toEqual({ uploaded: 2, failed: 0, skipped: 0 });
  });
});
