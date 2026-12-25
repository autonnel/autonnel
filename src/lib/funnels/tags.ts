export const MAX_TAG_LENGTH = 32;
export const MAX_TAGS_PER_FUNNEL = 20;

export class TagValidationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'TagValidationError';
  }
}

function cleanTags(input: Iterable<string>): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of input) {
    const tag = String(raw ?? '').trim().replace(/\s+/g, ' ');
    const key = tag.toLowerCase();
    if (!tag || seen.has(key)) continue;
    seen.add(key);
    out.push(tag);
  }
  return out;
}

export function normalizeTags(
  input: unknown,
  { max = MAX_TAGS_PER_FUNNEL, subject = 'A funnel' }: { max?: number; subject?: string } = {},
): string[] {
  if (!Array.isArray(input) || !input.every((t) => typeof t === 'string')) {
    throw new TagValidationError('tags must be a list of strings');
  }
  const tags = cleanTags(input);
  if (tags.some((t) => t.includes(','))) throw new TagValidationError('Tags cannot contain commas');
  const long = tags.find((t) => t.length > MAX_TAG_LENGTH);
  if (long) throw new TagValidationError(`Tag "${long}" is longer than ${MAX_TAG_LENGTH} characters`);
  if (tags.length > max) throw new TagValidationError(`${subject} can have at most ${max} tags`);
  return tags;
}

export function parseTagsParam(value: string | null | undefined): string[] {
  return value ? cleanTags(value.split(',')) : [];
}
