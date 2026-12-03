import type { Banner } from '@/lib/plugins/types';
import type { Data } from '@puckeditor/core';
import type { PageDomainDto } from '@/contracts/pages';

export interface PageMeta {
  title?: string;
  description?: string;
}

export interface Page {
  id: string;
  name: string;
  slug: string;
  type: string;
  editorType: string;
  status: string;
  draftData: Data | null;
  publishedData: Data | null;
  htmlContent: string | null;
  draftHtml: string | null;
  draftSettings: Record<string, any> | null;
  planContent: any;
  meta: PageMeta | null;
  settings: Record<string, any> | null;
}

export interface User {
  id: string;
  email: string;
  name: string | null;
}

export interface PageEditorProps {
  page: Page;
  products: any[];
  user: User | null;
  backHref?: string;
  storefrontHosts?: string[];
  availableDomains?: PageDomainDto[];
  initialDomainIds?: string[];
  initialDefaultDomainId?: string | null;
  publishNotice?: Banner | null;
  canLockPage?: boolean;
  historyHref?: string | null;
}

export type SaveStatus = 'saving' | 'saved' | 'error';

export interface SettingsPanelProps {
  pageName: string;
  setPageName: (v: string) => void;
  slug: string;
  setSlug: (v: string) => void;
  slugError: string;
  setSlugError: (v: string) => void;
  availableDomains: PageDomainDto[];
  domainIds: string[];
  setDomainIds: (v: string[]) => void;
  domainError: string;
  /** Effective default among `domainIds`. */
  defaultDomainId: string | null;
  setDefaultDomainId: (id: string) => void;
  savedDefaultDomainId: string | null;
  meta: PageMeta;
  setMeta: (v: PageMeta) => void;
  showCustomScripts: boolean;
  headContent: string;
  setHeadContent: (v: string) => void;
  bodyScripts: string;
  setBodyScripts: (v: string) => void;
  settingsSaveState: 'idle' | 'saving' | 'saved';
  onSave: () => void;
  embedded?: boolean;
}
