import { describe, it, expect, vi, afterEach } from 'vitest';
import { postGenerate } from './useImageGeneration';

afterEach(() => vi.unstubAllGlobals());

function lastBody(fetchMock: ReturnType<typeof vi.fn>) {
  return JSON.parse((fetchMock.mock.calls[0] as unknown as [string, RequestInit])[1].body as string);
}

describe('postGenerate', () => {
  it('sends pageId when given', async () => {
    const fetchMock = vi.fn(async () => new Response(JSON.stringify({ id: 'j1' }), { status: 200 }));
    vi.stubGlobal('fetch', fetchMock);
    expect(await postGenerate({ prompt: 'a cat', pageId: 'p1' })).toBe('j1');
    expect(lastBody(fetchMock)).toMatchObject({ prompt: 'a cat', pageId: 'p1' });
  });

  it('omits pageId when not given', async () => {
    const fetchMock = vi.fn(async () => new Response(JSON.stringify({ id: 'j1' }), { status: 200 }));
    vi.stubGlobal('fetch', fetchMock);
    await postGenerate({ prompt: 'a cat' });
    expect(lastBody(fetchMock).pageId).toBeUndefined();
  });
});
