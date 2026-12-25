import { makeFunnelDashboard } from './make-funnel-dashboard';
import { createLogger } from '@/lib/logger';

const logger = createLogger('DefaultFunnelUrl');

// The step or copy is already saved, and the first page's address still works, so a failure is only logged.
export async function assignDefaultFunnelUrl(funnelId: string, addedPageId?: string): Promise<void> {
  try {
    await makeFunnelDashboard().funnels.assignDefaultUrl(funnelId, addedPageId);
  } catch (error) {
    logger.warn('Could not give the funnel its own URL', { error, funnelId });
  }
}
