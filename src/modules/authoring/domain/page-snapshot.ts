export interface PageSnapshotSource {
  name: string;
  draftData: unknown;
  publishedData: unknown;
  draftHtml: string | null;
  htmlContent: string | null;
  draftSettings: unknown;
  settings: unknown;
  meta: unknown;
  planContent: unknown;
}

export interface PageSnapshot {
  draftData: unknown;
  html: string | null;
  settings: unknown;
  meta: unknown;
  planContent: unknown;
}

// What the editor shows (draft first), so unpublished edits are not lost.
export function pageSnapshot(source: PageSnapshotSource): PageSnapshot {
  return {
    draftData: source.draftData ?? source.publishedData ?? null,
    html: source.draftHtml ?? source.htmlContent ?? null,
    settings: source.draftSettings ?? source.settings ?? null,
    meta: source.meta ?? { title: source.name },
    planContent: source.planContent ?? null,
  };
}
