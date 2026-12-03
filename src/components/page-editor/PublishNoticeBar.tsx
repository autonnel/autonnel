import type { Banner } from '@/lib/plugins/types';

const COLORS: Record<NonNullable<Banner['kind']>, { bg: string; border: string; fg: string }> = {
  info: { bg: '#EFF6FF', border: '#BFDBFE', fg: '#1E3A8A' },
  warning: { bg: '#FEF3C7', border: '#FDE68A', fg: '#92400E' },
  error: { bg: '#FEE2E2', border: '#FECACA', fg: '#991B1B' },
};

export function PublishNoticeBar({ notice, onDismiss }: { notice: Banner; onDismiss: () => void }) {
  const c = COLORS[notice.kind ?? 'warning'];
  return (
    <div
      role="status"
      data-testid="publish-notice"
      style={{ background: c.bg, borderBottom: `1px solid ${c.border}`, color: c.fg }}
      className="px-4 py-2 text-[12.5px] flex items-center gap-3 flex-shrink-0"
    >
      <span className="flex-1 min-w-0">{notice.message}</span>
      {notice.actionLabel && notice.actionHref && (
        <a href={notice.actionHref} className="font-semibold underline shrink-0">
          {notice.actionLabel}
        </a>
      )}
      <button type="button" onClick={onDismiss} aria-label="Dismiss" className="shrink-0 px-1 opacity-70 hover:opacity-100">
        ×
      </button>
    </div>
  );
}
