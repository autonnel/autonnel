interface StepRef {
  stepSlug: string;
  pageId: string;
}

export function touchedStepPageIds(before: readonly StepRef[], after: readonly StepRef[]): string[] {
  const kept = new Set(after.map((s) => `${s.pageId}\u0000${s.stepSlug}`));
  const touched = before.filter((s) => s.pageId && !kept.has(`${s.pageId}\u0000${s.stepSlug}`)).map((s) => s.pageId);
  return [...new Set(touched)];
}
