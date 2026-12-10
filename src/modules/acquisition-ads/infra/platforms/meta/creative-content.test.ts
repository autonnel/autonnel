import { describe, it, expect } from 'vitest';
import { parseMetaCreative } from './creative-content';

describe('parseMetaCreative', () => {
  it('treats asset_feed_spec as dynamic', () => {
    const c = parseMetaCreative({ id: 'c1', asset_feed_spec: {}, thumbnail_url: 't' });
    expect(c).toMatchObject({ creativeExternalId: 'c1', format: 'dynamic', thumbnailSourceUrl: 't' });
  });

  it('reads a video creative with top-level title and body, preferring thumbnail_url', () => {
    const c = parseMetaCreative({
      id: 'c2',
      object_type: 'VIDEO',
      thumbnail_url: 't',
      image_url: 'i',
      title: 'H',
      body: 'B',
    });
    expect(c).toMatchObject({ format: 'video', thumbnailSourceUrl: 't', headline: 'H', body: 'B' });
  });

  it('falls back to video_data title and message', () => {
    const c = parseMetaCreative({
      id: 'c3',
      object_story_spec: { video_data: { title: 'H2', message: 'M' } },
      thumbnail_url: 't',
    });
    expect(c).toMatchObject({ format: 'video', headline: 'H2', body: 'M' });
  });

  it('detects carousels and reads link_data name and message', () => {
    const c = parseMetaCreative({
      id: 'c4',
      object_story_spec: { link_data: { child_attachments: [{}, {}], name: 'N', message: 'M' } },
      thumbnail_url: 't',
    });
    expect(c).toMatchObject({ format: 'carousel', headline: 'N', body: 'M' });
  });

  it('prefers image_url as the thumbnail of an image creative', () => {
    const c = parseMetaCreative({ id: 'c5', image_url: 'i', thumbnail_url: 't' });
    expect(c).toMatchObject({ format: 'image', thumbnailSourceUrl: 'i' });
  });

  it('returns other with nulls for an empty creative', () => {
    expect(parseMetaCreative({ id: 'c6' })).toEqual({
      creativeExternalId: 'c6',
      format: 'other',
      headline: null,
      body: null,
      thumbnailSourceUrl: null,
    });
  });

  it('treats empty strings as null and prefers title over link_data.name', () => {
    const c = parseMetaCreative({
      id: 'c7',
      title: '',
      body: '',
      object_story_spec: { link_data: { name: 'N', message: 'M' } },
    });
    expect(c).toMatchObject({ headline: 'N', body: 'M' });
  });

  it('caps the body at 2000 characters', () => {
    expect(parseMetaCreative({ id: 'c8', body: 'x'.repeat(2500) }).body).toHaveLength(2000);
  });

  it('survives a non-object input', () => {
    expect(parseMetaCreative(undefined)).toMatchObject({ creativeExternalId: null, format: 'other' });
  });
});
