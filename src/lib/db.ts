import { openDB, type DBSchema, type IDBPDatabase } from 'idb';
import type { VaultCategory, VaultItem } from '../types/vault';
import { blobToDataUrl, dataUrlToBlob } from './imageUtils';

interface RecallVaultDB extends DBSchema {
  items: {
    key: string;
    value: VaultItem;
    indexes: {
      'by-createdAt': number;
      'by-category': VaultCategory;
      'by-expiryDate': string;
    };
  };
}

const DB_NAME = 'recallvault-db';
const DB_VERSION = 1;

let dbPromise: Promise<IDBPDatabase<RecallVaultDB>> | null = null;

function getDb(): Promise<IDBPDatabase<RecallVaultDB>> {
  if (!dbPromise) {
    dbPromise = openDB<RecallVaultDB>(DB_NAME, DB_VERSION, {
      upgrade(db) {
        if (!db.objectStoreNames.contains('items')) {
          const store = db.createObjectStore('items', { keyPath: 'id' });
          store.createIndex('by-createdAt', 'createdAt');
          store.createIndex('by-category', 'category');
          store.createIndex('by-expiryDate', 'expiryDate');
        }
      },
    });
  }
  return dbPromise;
}

export async function getAllItems(): Promise<VaultItem[]> {
  const db = await getDb();
  const items = await db.getAllFromIndex('items', 'by-createdAt');
  // Normalize Float32Array in case structured clone returned plain array or typed array
  return items
    .map((item) => ({
      ...item,
      embedding: item.embedding ? new Float32Array(item.embedding) : null,
    }))
    .reverse();
}

export async function saveItem(item: VaultItem): Promise<void> {
  const db = await getDb();
  await db.put('items', item);
}

export async function deleteItem(id: string): Promise<void> {
  const db = await getDb();
  await db.delete('items', id);
}

export async function clearAllItems(): Promise<void> {
  const db = await getDb();
  await db.clear('items');
}

export interface VaultStorageStats {
  vaultBytes: number;
  quotaBytes: number | null;
  usageBytes: number | null;
  itemCount: number;
}

export async function getStorageStats(): Promise<VaultStorageStats> {
  const items = await getAllItems();
  let vaultBytes = 0;
  for (const item of items) {
    vaultBytes += item.imageBlob.size + item.thumbnailBlob.size;
    vaultBytes += item.ocrText.length * 2 + item.userNote.length * 2;
    if (item.embedding) {
      vaultBytes += item.embedding.byteLength;
    }
  }

  let quotaBytes: number | null = null;
  let usageBytes: number | null = null;
  if (typeof navigator !== 'undefined' && navigator.storage?.estimate) {
    try {
      const est = await navigator.storage.estimate();
      quotaBytes = est.quota ?? null;
      usageBytes = est.usage ?? null;
    } catch {
      // Ignore storage estimate failure
    }
  }

  return {
    vaultBytes,
    quotaBytes,
    usageBytes,
    itemCount: items.length,
  };
}

interface ExportedItem {
  id: string;
  createdAt: number;
  updatedAt: number;
  imageDataUrl: string;
  thumbnailDataUrl: string;
  width: number;
  height: number;
  ocrText: string;
  userNote: string;
  embedding: number[] | null;
  category: VaultCategory;
  entities: VaultItem['entities'];
  expiryDate: string | null;
  sourceName: string;
}

export async function exportVaultBackup(): Promise<string> {
  const items = await getAllItems();
  const exported: ExportedItem[] = await Promise.all(
    items.map(async (item) => ({
      id: item.id,
      createdAt: item.createdAt,
      updatedAt: item.updatedAt,
      imageDataUrl: await blobToDataUrl(item.imageBlob),
      thumbnailDataUrl: await blobToDataUrl(item.thumbnailBlob),
      width: item.width,
      height: item.height,
      ocrText: item.ocrText,
      userNote: item.userNote,
      embedding: item.embedding ? Array.from(item.embedding) : null,
      category: item.category,
      entities: item.entities,
      expiryDate: item.expiryDate,
      sourceName: item.sourceName,
    })),
  );

  return JSON.stringify(
    {
      app: 'RecallVault',
      version: 1,
      exportedAt: new Date().toISOString(),
      items: exported,
    },
    null,
    2,
  );
}

export async function importVaultBackup(jsonText: string): Promise<number> {
  const parsed = JSON.parse(jsonText) as { app?: string; items?: ExportedItem[] };
  if (!parsed || !Array.isArray(parsed.items)) {
    throw new Error('Invalid RecallVault backup file.');
  }

  const db = await getDb();
  let count = 0;

  for (const raw of parsed.items) {
    if (!raw.id || !raw.imageDataUrl || !raw.thumbnailDataUrl) continue;
    const [imageBlob, thumbnailBlob] = await Promise.all([
      dataUrlToBlob(raw.imageDataUrl),
      dataUrlToBlob(raw.thumbnailDataUrl),
    ]);

    const item: VaultItem = {
      id: raw.id,
      createdAt: raw.createdAt || Date.now(),
      updatedAt: raw.updatedAt || Date.now(),
      imageBlob,
      thumbnailBlob,
      width: raw.width || 1280,
      height: raw.height || 720,
      ocrText: raw.ocrText || '',
      userNote: raw.userNote || '',
      embedding: raw.embedding ? new Float32Array(raw.embedding) : null,
      category: raw.category || 'Other',
      entities: raw.entities || {
        amounts: [],
        dates: [],
        referenceIds: [],
        primaryAmount: null,
        primaryAmountValue: null,
      },
      expiryDate: raw.expiryDate ?? null,
      sourceName: raw.sourceName || 'Imported item',
      needsEmbedding: !raw.embedding,
    };
    await db.put('items', item);
    count += 1;
  }

  return count;
}
