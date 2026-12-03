export type CoreScope = 'store' | 'me';

export const STORE_OWNER_KEY = 'store';

export type { CoreMemoryView, MemoryRevisionView as RevisionView } from '@/contracts/settings';

export type MemoryAuthor = {
  kind: 'person' | 'assistant';
  userId: string | null;
  conversationId?: string | null;
  reason?: string;
};

export class MemoryError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'MemoryError';
  }
}
