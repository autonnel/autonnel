import { getStorageContext, getStorageContextByPage, type StorageContext } from '@/lib/config/storage';
import { createLogger } from '@/lib/logger';

const logger = createLogger('LlmOutputStorage');

// A generation job can outlive its page; its output then goes to global storage.
export async function resolveOutputStorage(pageId: string | undefined): Promise<StorageContext> {
  if (pageId) {
    const byPage = await getStorageContextByPage(pageId);
    if (byPage) return byPage;
    logger.debug('page not found for output storage, using global', { pageId });
  }
  return getStorageContext();
}
