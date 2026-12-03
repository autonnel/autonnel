import React, { useState } from 'react';
import { Loader2 } from 'lucide-react';
import { Modal, Input, dsFieldLabelClass } from '@/components/primitives';
import { apiCall } from '@/lib/api/client';
import { PAGE_NAME_MAX } from '@/contracts/pages';

interface SaveAsTemplateDialogProps {
  pageId: string;
  defaultName: string;
  beforeSave?: () => Promise<void>;
  onClose: () => void;
}

const secondaryClass =
  'inline-flex items-center justify-center font-medium rounded-[7px] h-8 px-3 text-[13px] bg-ds-card border border-ds-line text-ds-ink hover:bg-[#F9FAFB]';
const primaryClass =
  'inline-flex items-center justify-center gap-1.5 font-medium rounded-[7px] h-8 px-3 text-[13px] bg-ds-ink border border-ds-ink text-ds-card hover:bg-[#1F2937] disabled:opacity-60 disabled:cursor-not-allowed';

export default function SaveAsTemplateDialog({ pageId, defaultName, beforeSave, onClose }: SaveAsTemplateDialogProps) {
  const [name, setName] = useState(defaultName);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [savedName, setSavedName] = useState<string | null>(null);

  const save = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError('');
    try {
      if (beforeSave) await beforeSave();
      const saved = await apiCall('POST /api/page/:pageId/save-as-template', { name }, { params: { pageId } });
      setSavedName(saved.name);
    } catch (err) {
      setError(err instanceof Error && err.message ? err.message : 'Failed to save template');
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal isOpen={true} onClose={onClose} title="Save as template" maxWidth="md">
      {savedName !== null ? (
        <div className="flex flex-col gap-4">
          <p className="text-[13px] text-ds-ink">Saved as template "{savedName}"</p>
          <p className="text-[12px] text-ds-muted">It appears under Saved templates when you create a page.</p>
          <div className="flex justify-end">
            <button type="button" onClick={onClose} className={primaryClass}>
              Done
            </button>
          </div>
        </div>
      ) : (
        <form onSubmit={save} className="flex flex-col gap-4">
          <p className="text-[12px] text-ds-muted">
            The template is a frozen copy of this page's current content, products and settings.
          </p>
          <div className="flex flex-col gap-1.5">
            <label htmlFor={`template-name-${pageId}`} className={dsFieldLabelClass}>
              Template name
            </label>
            <Input
              id={`template-name-${pageId}`}
              value={name}
              maxLength={PAGE_NAME_MAX}
              onChange={(e) => setName(e.target.value)}
              autoFocus
            />
          </div>
          {error && <p className="text-[12.5px] text-[#B91C1C]">{error}</p>}
          <div className="flex justify-end gap-2">
            <button type="button" onClick={onClose} className={secondaryClass}>
              Cancel
            </button>
            <button type="submit" disabled={busy} className={primaryClass}>
              {busy && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
              Save
            </button>
          </div>
        </form>
      )}
    </Modal>
  );
}
