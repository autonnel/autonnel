import React from 'react';
import { Lock } from 'lucide-react';
import PageLockButton from '@/components/pages/PageLockButton';

interface LockedPageViewProps {
  pageId: string;
  pageName: string;
  lockedAt: string;
  lockedBy: string | null;
  previewHref: string | null;
  backHref: string;
  canLock: boolean;
}

const linkClass =
  'inline-flex items-center justify-center font-medium rounded-[7px] h-8 px-3 text-[13px] bg-ds-card border border-ds-line text-ds-ink hover:bg-[#F9FAFB] no-underline';

export function LockedPageView({ pageId, pageName, lockedAt, lockedBy, previewHref, backHref, canLock }: LockedPageViewProps) {
  const when = `${new Date(lockedAt).toISOString().slice(0, 16).replace('T', ' ')} UTC`;
  return (
    <div className="flex min-h-screen items-center justify-center bg-ds-surface2 p-6">
      <div className="w-full max-w-md rounded-[10px] border border-ds-line bg-ds-card p-6">
        <div className="flex items-center gap-2 text-ds-ink">
          <Lock className="h-4 w-4" aria-hidden="true" />
          <h1 className="text-[15px] font-semibold">{pageName}</h1>
        </div>
        <p className="mt-3 text-[13px] text-ds-ink">This page is locked. Unlock it to edit.</p>
        <p className="mt-1 text-[12px] text-ds-muted">
          {`Locked ${when}${lockedBy ? ` by ${lockedBy}` : ''}`}
        </p>
        <div className="mt-5 flex flex-wrap gap-2">
          <a href={backHref} className={linkClass}>
            Back
          </a>
          {previewHref && (
            <a href={previewHref} target="_blank" rel="noreferrer" className={linkClass}>
              Preview
            </a>
          )}
          {canLock && <PageLockButton pageId={pageId} locked={true} size="toolbar" />}
        </div>
      </div>
    </div>
  );
}
