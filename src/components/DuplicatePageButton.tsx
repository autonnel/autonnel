import * as React from 'react';
import { apiCall, ApiCallError } from '@/lib/api/client';

interface DuplicatePageButtonProps {
  pageId: string;
}

export default function DuplicatePageButton({ pageId }: DuplicatePageButtonProps) {
  const [busy, setBusy] = React.useState(false);

  const handleDuplicate = async () => {
    if (busy) return;
    setBusy(true);
    try {
      await apiCall('POST /api/page/copy', { sourcePageId: pageId });
      window.location.reload();
    } catch (e) {
      window.alert(e instanceof ApiCallError ? e.message : 'Failed to duplicate page');
      setBusy(false);
    }
  };

  return (
    <button
      type="button"
      onClick={handleDuplicate}
      disabled={busy}
      className="inline-flex items-center justify-center font-medium rounded-[6px] h-7 px-2.5 text-[12px] bg-ds-card border border-ds-line text-ds-ink hover:bg-[#F9FAFB] disabled:opacity-50 disabled:cursor-wait"
    >
      {busy ? 'Duplicating…' : 'Duplicate'}
    </button>
  );
}
