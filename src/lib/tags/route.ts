import { z } from 'zod';
import { ApiError } from '@/lib/api/define-route';
import { TagValidationError } from '@/lib/funnels/tags';
import type { TagEntity, TagTypeInfo } from '@/lib/tags/filter';

export const tagTypesSchema = (types: readonly TagTypeInfo[]) =>
  z.array(z.string().refine((id): id is TagEntity => types.some((t) => t.id === id)));

export async function tagErrors<T>(run: () => Promise<T>): Promise<T> {
  try {
    return await run();
  } catch (err) {
    if (err instanceof TagValidationError) throw new ApiError(400, err.message);
    throw err;
  }
}
