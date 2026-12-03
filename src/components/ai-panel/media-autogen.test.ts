import { describe, it, expect, vi, afterEach } from 'vitest';
import { generatePendingMedia, type PendingMediaItem } from './media-autogen';

const item: PendingMediaItem = {
  key: 'k1',
  componentId: null,
  componentIndex: 0,
  componentType: 'Hero',
  fieldPath: ['image'],
  label: 'Image',
  prompt: 'a cat',
  mediaType: 'image',
  aspectRatio: '1:1',
};

afterEach(() => vi.unstubAllGlobals());

describe('generatePendingMedia', () => {
  it('sends the page id with the generate request so output lands in page storage', async () => {
    const fetchMock = vi.fn(async () => new Response('{}', { status: 500 }));
    vi.stubGlobal('fetch', fetchMock);
    await generatePendingMedia([item], { planId: 'p1', apply: () => {} });
    const body = JSON.parse((fetchMock.mock.calls[0] as unknown as [string, RequestInit])[1].body as string);
    expect(body).toMatchObject({ planId: 'p1', pageId: 'p1', purpose: 'component_media' });
  });
});
