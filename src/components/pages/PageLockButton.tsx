import React, { useState } from 'react';
import { Lock, LockOpen } from 'lucide-react';
import { apiCall, ApiCallError } from '@/lib/api/client';
import { UnlockDialog } from '@/components/page-editor/UnlockDialog';

interface PageLockButtonProps {
  pageId: string;
  locked: boolean;
  size?: 'row' | 'toolbar';
  beforeLock?: () => Promise<void>;
  onChange?: () => void;
}

const BASE =
  'inline-flex items-center justify-center gap-1.5 whitespace-nowrap font-medium bg-ds-card border border-ds-line text-ds-ink hover:bg-[#F9FAFB] disabled:opacity-60';

function reload() {
  window.location.reload();
}

export default function PageLockButton({ pageId, locked, size = 'row', beforeLock, onChange = reload }: PageLockButtonProps) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<{ message: string; needsSetup: boolean } | null>(null);
  const [unlocking, setUnlocking] = useState(false);
  const label = locked ? 'Unlock page' : 'Lock page';
  const Icon = locked ? LockOpen : Lock;

  const lock = async () => {
    setBusy(true);
    setError(null);
    try {
      if (beforeLock) await beforeLock();
      await apiCall('POST /api/page/:pageId/lock', null, { params: { pageId } });
      onChange();
    } catch (err) {
      const needsSetup = err instanceof ApiCallError && err.body.code === 'NOT_ENROLLED';
      setError({ message: err instanceof Error ? err.message : 'Could not lock the page', needsSetup });
    } finally {
      setBusy(false);
    }
  };

  return (
    <span className="relative inline-flex">
      <button
        type="button"
        onClick={locked ? () => setUnlocking(true) : lock}
        disabled={busy}
        aria-label={label}
        title={label}
        className={size === 'row' ? `${BASE} h-7 w-7 rounded-[6px]` : `${BASE} h-8 px-3 text-[13px] rounded-[7px]`}
      >
        <Icon className="h-3.5 w-3.5" aria-hidden="true" />
        {size === 'toolbar' && (locked ? 'Unlock' : 'Lock')}
      </button>
      {error && (
        <span role="alert" className="absolute right-0 top-full z-10 mt-1 w-56 rounded-[6px] border border-ds-line bg-ds-card p-2 text-left text-[12px] text-ds-ink shadow">
          {error.message}{' '}
          {error.needsSetup && (
            <a href="/account/security" className="text-ds-accent underline">
              Set up authenticator
            </a>
          )}
        </span>
      )}
      {unlocking && <UnlockDialog pageId={pageId} onClose={() => setUnlocking(false)} onUnlocked={onChange} />}
    </span>
  );
}
