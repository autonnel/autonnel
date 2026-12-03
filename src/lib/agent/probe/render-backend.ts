import { getBinding } from '@/lib/runtime/env';
import {
  getBrowserRenderingCredentials,
  type BrowserRenderingCredentials,
} from '@/lib/services/page-import/cf-browser-rendering';

export type RenderBackend =
  | { kind: 'binding'; binding: unknown }
  | { kind: 'api'; credentials: BrowserRenderingCredentials };

export async function resolveRenderBackend(): Promise<RenderBackend | null> {
  const binding = getBinding('BROWSER');
  if (binding) return { kind: 'binding', binding };
  const credentials = await getBrowserRenderingCredentials();
  return credentials ? { kind: 'api', credentials } : null;
}
