function escapeAttr(value: string): string {
  return value.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

// One source image serves every icon slot; browsers scale it for tabs and home screens.
export function buildFaviconHtml(faviconUrl: string | null | undefined): string {
  if (!faviconUrl) return '';
  const href = escapeAttr(faviconUrl);
  return `<link rel="icon" href="${href}"><link rel="apple-touch-icon" href="${href}">`;
}
