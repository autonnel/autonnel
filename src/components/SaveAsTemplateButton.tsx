import React, { useState } from 'react';
import { LayoutTemplate } from 'lucide-react';
import SaveAsTemplateDialog from './pages/SaveAsTemplateDialog';

interface SaveAsTemplateButtonProps {
  pageId: string;
  pageName: string;
  beforeSave?: () => Promise<void>;
  size?: 'row' | 'toolbar';
}

const LABEL = 'Save as template';
const BASE = 'inline-flex items-center justify-center whitespace-nowrap font-medium bg-ds-card border border-ds-line text-ds-ink hover:bg-[#F9FAFB]';

export default function SaveAsTemplateButton({ pageId, pageName, beforeSave, size = 'row' }: SaveAsTemplateButtonProps) {
  const [open, setOpen] = useState(false);
  return (
    <>
      {size === 'row' ? (
        <button
          type="button"
          onClick={() => setOpen(true)}
          aria-label={LABEL}
          title={LABEL}
          className={`${BASE} h-7 w-7 rounded-[6px]`}
        >
          <LayoutTemplate className="h-3.5 w-3.5" aria-hidden="true" />
        </button>
      ) : (
        <button type="button" onClick={() => setOpen(true)} className={`${BASE} h-8 px-3 text-[13px] rounded-[7px]`}>
          {LABEL}
        </button>
      )}
      {open && (
        <SaveAsTemplateDialog pageId={pageId} defaultName={pageName} beforeSave={beforeSave} onClose={() => setOpen(false)} />
      )}
    </>
  );
}
