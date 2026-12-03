import React, { useState } from 'react';
import { Loader2 } from 'lucide-react';
import { Modal, Input, dsFieldLabelClass } from '@/components/primitives';
import { apiCall } from '@/lib/api/client';

interface UnlockDialogProps {
  pageId: string;
  onClose: () => void;
  onUnlocked: () => void;
}

const secondaryClass =
  'inline-flex items-center justify-center font-medium rounded-[7px] h-8 px-3 text-[13px] bg-ds-card border border-ds-line text-ds-ink hover:bg-[#F9FAFB]';
const primaryClass =
  'inline-flex items-center justify-center gap-1.5 font-medium rounded-[7px] h-8 px-3 text-[13px] bg-ds-ink border border-ds-ink text-ds-card hover:bg-[#1F2937] disabled:opacity-60 disabled:cursor-not-allowed';

export function UnlockDialog({ pageId, onClose, onUnlocked }: UnlockDialogProps) {
  const [code, setCode] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError('');
    try {
      await apiCall('POST /api/page/:pageId/unlock', { code }, { params: { pageId } });
      onUnlocked();
    } catch (err) {
      setError(err instanceof Error && err.message ? err.message : 'Could not unlock the page');
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal isOpen={true} onClose={onClose} title="Unlock page" maxWidth="sm">
      <form onSubmit={submit} className="flex flex-col gap-4">
        <p className="text-[12px] text-ds-muted">Enter the current code from the authenticator app on your phone.</p>
        <div className="flex flex-col gap-1.5">
          <label htmlFor={`unlock-code-${pageId}`} className={dsFieldLabelClass}>
            6-digit code
          </label>
          <Input
            id={`unlock-code-${pageId}`}
            value={code}
            inputMode="numeric"
            autoComplete="one-time-code"
            maxLength={7}
            onChange={(e) => setCode(e.target.value)}
            autoFocus
          />
        </div>
        {error && <p className="text-[12.5px] text-[#B91C1C]">{error}</p>}
        <div className="flex justify-end gap-2">
          <button type="button" onClick={onClose} className={secondaryClass}>
            Cancel
          </button>
          <button type="submit" disabled={busy || code.replace(/\s/g, '').length !== 6} className={primaryClass}>
            {busy && <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />}
            Unlock
          </button>
        </div>
      </form>
    </Modal>
  );
}
