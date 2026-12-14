export type VaultCategory = 'Receipts' | 'Tickets' | 'Notes' | 'Warranty' | 'Other';

export const VAULT_CATEGORIES: VaultCategory[] = [
  'Receipts',
  'Tickets',
  'Notes',
  'Warranty',
  'Other',
];

export interface ExtractedEntities {
  amounts: string[];
  dates: string[];
  referenceIds: string[];
  primaryAmount: string | null;
  primaryAmountValue: number | null;
}

export interface VaultItem {
  id: string;
  createdAt: number;
  updatedAt: number;
  imageBlob: Blob;
  thumbnailBlob: Blob;
  width: number;
  height: number;
  ocrText: string;
  userNote: string;
  embedding: Float32Array | null;
  category: VaultCategory;
  entities: ExtractedEntities;
  expiryDate: string | null; // YYYY-MM-DD
  sourceName: string;
  needsEmbedding?: boolean;
}

export type SortOption = 'best_match' | 'newest' | 'amount_desc';

export type ModelPhase = 'idle' | 'downloading' | 'initializing' | 'ready' | 'error';

export interface ModelStatus {
  phase: ModelPhase;
  progress: number; // 0 to 100
  message: string;
  backend: 'webgpu' | 'wasm' | null;
  ocrReady: boolean;
}

export interface QueueProgress {
  active: boolean;
  total: number;
  completed: number;
  currentName: string;
  stage: 'optimizing' | 'ocr' | 'embedding' | 'saving';
}

export interface SearchResult {
  item: VaultItem;
  matchScore: number | null; // 0-100 percentage when searching
}
