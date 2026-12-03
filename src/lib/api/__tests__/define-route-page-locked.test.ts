import { describe, it, expect } from 'vitest';
import { defineRoute } from '../define-route';
import { PageLockedError, PAGE_LOCKED_MESSAGE } from '@/lib/pages/page-lock';

describe('defineRoute with a locked page', () => {
  it('answers 423 with the PAGE_LOCKED code', async () => {
    const route = defineRoute('GET /api/page/:pageId' as never, {}, async () => {
      throw new PageLockedError(['p1']);
    });
    const res = (await route({
      request: new Request('https://h/api/page/p1'),
      url: new URL('https://h/api/page/p1'),
      params: { pageId: 'p1' },
      locals: {},
    } as never)) as Response;
    expect(res.status).toBe(423);
    expect(await res.json()).toEqual({ error: PAGE_LOCKED_MESSAGE, code: 'PAGE_LOCKED' });
  });
});
