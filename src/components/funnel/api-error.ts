export interface ApiErrorBody {
  error?: string;
  detail?: string;
}

export function apiErrorMessage(body: ApiErrorBody | null | undefined, fallback: string): string {
  return body?.detail || body?.error || fallback;
}
