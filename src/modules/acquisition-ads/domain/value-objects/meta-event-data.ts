export interface MetaMatch {
  encryptedBrowser?: string;
  fbp?: string;
  hashes?: Partial<Record<'fn' | 'ln' | 'ct' | 'st' | 'zp' | 'country' | 'external_id', string>>;
}

export interface MetaEventData {
  match?: MetaMatch;
  orderId?: string;
  items?: Array<{ id: string; quantity: number; itemPriceMinor: number }>;
}
