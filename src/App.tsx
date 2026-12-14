import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertCircle,
  CalendarClock,
  CheckCircle2,
  Cpu,
  ImagePlus,
  Loader2,
  Mic,
  MicOff,
  Search,
  Settings,
  ShieldCheck,
  Sparkles,
  Upload,
  WifiOff,
  X,
} from 'lucide-react';
import { ItemDetailModal } from './components/ItemDetailModal';
import { PWAInstallButton } from './components/PWAInstallButton';
import { SettingsSheet } from './components/SettingsSheet';
import { VaultCard } from './components/VaultCard';
import { useOnlineStatus } from './hooks/useOnlineStatus';
import { aiClient } from './lib/aiClient';
import { deleteItem, getAllItems, saveItem } from './lib/db';
import { extractEntities, rankVaultItems } from './lib/extractors';
import { processImageFile } from './lib/imageUtils';
import { generateSampleScreenshots } from './lib/sampleGenerator';
import {
  VAULT_CATEGORIES,
  type ModelStatus,
  type QueueProgress,
  type SortOption,
  type VaultCategory,
  type VaultItem,
} from './types/vault';

interface SpeechRecognitionInstance {
  continuous: boolean;
  interimResults: boolean;
  lang: string;
  onresult: ((event: { results: ArrayLike<ArrayLike<{ transcript: string }>> }) => void) | null;
  onerror: (() => void) | null;
  onend: (() => void) | null;
  start: () => void;
  stop: () => void;
}

function getSpeechRecognitionConstructor(): (new () => SpeechRecognitionInstance) | null {
  if (typeof window === 'undefined') return null;
  const w = window as unknown as {
    SpeechRecognition?: new () => SpeechRecognitionInstance;
    webkitSpeechRecognition?: new () => SpeechRecognitionInstance;
  };
  return w.SpeechRecognition ?? w.webkitSpeechRecognition ?? null;
}

function daysUntilExpiry(dateStr: string | null): number | null {
  if (!dateStr) return null;
  const target = new Date(`${dateStr}T00:00:00`);
  if (Number.isNaN(target.getTime())) return null;
  const today = new Date();
  today.setHours(0, 0, 0, 0);
  return Math.round((target.getTime() - today.getTime()) / (1000 * 60 * 60 * 24));
}

export default function App() {
  const isOnline = useOnlineStatus();
  const [items, setItems] = useState<VaultItem[]>([]);
  const [loadingVault, setLoadingVault] = useState(true);

  const [modelStatus, setModelStatus] = useState<ModelStatus>(() => aiClient.getStatus());
  const [query, setQuery] = useState('');
  const [queryEmbedding, setQueryEmbedding] = useState<Float32Array | null>(null);
  const [isSearchingEmbed, setIsSearchingEmbed] = useState(false);

  const [categoryFilter, setCategoryFilter] = useState<VaultCategory | 'All'>('All');
  const [sortBy, setSortBy] = useState<SortOption>('best_match');

  const [selectedItemId, setSelectedItemId] = useState<string | null>(null);
  const [showSettings, setShowSettings] = useState(false);

  const [queue, setQueue] = useState<QueueProgress | null>(null);
  const [toast, setToast] = useState<string | null>(null);
  const [isListening, setIsListening] = useState(false);
  const [isDraggingOver, setIsDraggingOver] = useState(false);

  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const recognitionRef = useRef<SpeechRecognitionInstance | null>(null);
  const toastTimerRef = useRef<number | null>(null);
  const backfillStartedRef = useRef(false);

  const SpeechRecCtor = useMemo(() => getSpeechRecognitionConstructor(), []);

  const showToast = useCallback((message: string) => {
    setToast(message);
    if (toastTimerRef.current) {
      window.clearTimeout(toastTimerRef.current);
    }
    toastTimerRef.current = window.setTimeout(() => {
      setToast(null);
    }, 2600);
  }, []);

  const reloadVault = useCallback(async () => {
    try {
      const loaded = await getAllItems();
      setItems(loaded);
    } catch (err) {
      console.error('Failed to read IndexedDB:', err);
      showToast('Unable to read local Vault storage');
    } finally {
      setLoadingVault(false);
    }
  }, [showToast]);

  // Boot AI worker & load local IndexedDB items
  useEffect(() => {
    const unsub = aiClient.subscribe((status) => {
      setModelStatus(status);
    });
    aiClient.init();
    void reloadVault();

    return () => {
      unsub();
    };
  }, [reloadVault]);

  // Backfill embeddings for items saved while the embedding model was still downloading
  useEffect(() => {
    if (modelStatus.phase !== 'ready' || backfillStartedRef.current) return;
    const pending = items.filter((item) => !item.embedding && (item.ocrText.trim() || item.userNote.trim()));
    if (pending.length === 0) return;

    backfillStartedRef.current = true;
    let cancelled = false;

    void (async () => {
      for (const item of pending) {
        if (cancelled) break;
        try {
          const combinedText = [item.ocrText, item.userNote].filter(Boolean).join('\n');
          const { embedding, category } = await aiClient.embedText(combinedText);
          if (embedding) {
            const updated: VaultItem = {
              ...item,
              embedding,
              category: item.category === 'Other' ? category : item.category,
              needsEmbedding: false,
            };
            await saveItem(updated);
            setItems((prev) => prev.map((p) => (p.id === updated.id ? updated : p)));
          }
        } catch {
          // Ignore individual backfill failure
        }
      }
      backfillStartedRef.current = false;
    })();

    return () => {
      cancelled = true;
    };
  }, [items, modelStatus.phase]);

  // Compute query embedding inside Web Worker when searching
  useEffect(() => {
    const trimmed = query.trim();
    if (!trimmed || modelStatus.phase !== 'ready') {
      setQueryEmbedding(null);
      setIsSearchingEmbed(false);
      return;
    }

    let cancelled = false;
    setIsSearchingEmbed(true);

    const timer = window.setTimeout(() => {
      void aiClient
        .embedQuery(trimmed)
        .then((vec) => {
          if (!cancelled) {
            setQueryEmbedding(vec);
          }
        })
        .catch(() => {
          if (!cancelled) setQueryEmbedding(null);
        })
        .finally(() => {
          if (!cancelled) setIsSearchingEmbed(false);
        });
    }, 120);

    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [query, modelStatus.phase]);

  const ingestBlobs = useCallback(
    async (
      entries: Array<{ fileName: string; blob: Blob; suggestedExpiryDate?: string | null }>,
    ) => {
      if (entries.length === 0) return;

      setQueue({
        active: true,
        total: entries.length,
        completed: 0,
        currentName: entries[0].fileName,
        stage: 'optimizing',
      });

      let savedCount = 0;

      for (let i = 0; i < entries.length; i++) {
        const entry = entries[i];
        try {
          setQueue({
            active: true,
            total: entries.length,
            completed: i,
            currentName: entry.fileName,
            stage: 'optimizing',
          });

          const processed = await processImageFile(entry.blob);

          setQueue({
            active: true,
            total: entries.length,
            completed: i,
            currentName: entry.fileName,
            stage: 'ocr',
          });

          const aiResult = await aiClient.processImage(processed.imageBlob, (stage) => {
            setQueue((prev) => (prev ? { ...prev, stage } : prev));
          });

          setQueue({
            active: true,
            total: entries.length,
            completed: i,
            currentName: entry.fileName,
            stage: 'saving',
          });

          const entities = extractEntities(aiResult.ocrText);
          const now = Date.now();
          const newItem: VaultItem = {
            id: crypto.randomUUID(),
            createdAt: now + i,
            updatedAt: now + i,
            imageBlob: processed.imageBlob,
            thumbnailBlob: processed.thumbnailBlob,
            width: processed.width,
            height: processed.height,
            ocrText: aiResult.ocrText,
            userNote: '',
            embedding: aiResult.embedding,
            category: aiResult.category,
            entities,
            expiryDate: entry.suggestedExpiryDate ?? null,
            sourceName: entry.fileName,
            needsEmbedding: !aiResult.embedding,
          };

          await saveItem(newItem);
          setItems((prev) => [newItem, ...prev]);
          savedCount += 1;
        } catch (err) {
          console.error(`Failed indexing ${entry.fileName}:`, err);
        }
      }

      setQueue(null);
      if (savedCount > 0) {
        showToast(
          `Indexed ${savedCount} screenshot${savedCount === 1 ? '' : 's'} offline`,
        );
      } else {
        showToast('Could not process selected image');
      }
    },
    [showToast],
  );

  const handleFileSelection = async (fileList: FileList | null) => {
    if (!fileList || fileList.length === 0) return;
    const imageFiles = Array.from(fileList).filter((f) => f.type.startsWith('image/'));
    if (imageFiles.length === 0) {
      showToast('Please select image files');
      return;
    }
    await ingestBlobs(
      imageFiles.map((f) => ({
        fileName: f.name || 'Screenshot',
        blob: f,
      })),
    );
  };

  const handleLoadSamples = async () => {
    try {
      const samples = await generateSampleScreenshots();
      await ingestBlobs(samples);
    } catch {
      showToast('Failed to generate sample screenshots');
    }
  };

  const handleSaveEdits = async (
    itemId: string,
    updates: {
      ocrText: string;
      userNote: string;
      category: VaultCategory;
      expiryDate: string | null;
    },
  ) => {
    const existing = items.find((i) => i.id === itemId);
    if (!existing) return;

    const combinedText = [updates.ocrText, updates.userNote].filter(Boolean).join('\n');
    const entities = extractEntities(combinedText);
    let embedding = existing.embedding;

    try {
      const res = await aiClient.embedText(combinedText);
      if (res.embedding) embedding = res.embedding;
    } catch {
      // Keep existing embedding if model unavailable
    }

    const updatedItem: VaultItem = {
      ...existing,
      ...updates,
      entities,
      embedding,
      updatedAt: Date.now(),
      needsEmbedding: !embedding,
    };

    await saveItem(updatedItem);
    setItems((prev) => prev.map((i) => (i.id === itemId ? updatedItem : i)));
  };

  const handleSaveRedactedImage = async (itemId: string, newBlob: Blob) => {
    const existing = items.find((i) => i.id === itemId);
    if (!existing) return;
    const processed = await processImageFile(newBlob);
    const updatedItem: VaultItem = {
      ...existing,
      imageBlob: processed.imageBlob,
      thumbnailBlob: processed.thumbnailBlob,
      width: processed.width,
      height: processed.height,
      updatedAt: Date.now(),
    };
    await saveItem(updatedItem);
    setItems((prev) => prev.map((i) => (i.id === itemId ? updatedItem : i)));
  };

  const handleDeleteItem = async (itemId: string) => {
    await deleteItem(itemId);
    setItems((prev) => prev.filter((i) => i.id !== itemId));
    setSelectedItemId(null);
    showToast('Item deleted from Vault');
  };

  const toggleVoiceSearch = () => {
    if (!SpeechRecCtor) return;
    if (isListening && recognitionRef.current) {
      recognitionRef.current.stop();
      setIsListening(false);
      return;
    }
    try {
      const recognition = new SpeechRecCtor();
      recognition.continuous = false;
      recognition.interimResults = true;
      recognition.lang = 'en-US';
      recognition.onresult = (event) => {
        const last = event.results[event.results.length - 1];
        const transcript = last?.[0]?.transcript;
        if (transcript) setQuery(transcript);
      };
      recognition.onerror = () => setIsListening(false);
      recognition.onend = () => setIsListening(false);
      recognitionRef.current = recognition;
      recognition.start();
      setIsListening(true);
    } catch {
      setIsListening(false);
    }
  };

  const categoryCounts = useMemo(() => {
    const counts: Record<VaultCategory | 'All', number> = {
      All: items.length,
      Receipts: 0,
      Tickets: 0,
      Notes: 0,
      Warranty: 0,
      Other: 0,
    };
    for (const item of items) {
      counts[item.category] = (counts[item.category] || 0) + 1;
    }
    return counts;
  }, [items]);

  const expiringItems = useMemo(() => {
    return items
      .map((item) => ({ item, days: daysUntilExpiry(item.expiryDate) }))
      .filter((entry): entry is { item: VaultItem; days: number } => entry.days !== null && entry.days <= 14)
      .sort((a, b) => a.days - b.days);
  }, [items]);

  const rankedResults = useMemo(
    () => rankVaultItems(items, query, queryEmbedding, categoryFilter, sortBy),
    [items, query, queryEmbedding, categoryFilter, sortBy],
  );

  const selectedItem = useMemo(
    () => items.find((i) => i.id === selectedItemId) ?? null,
    [items, selectedItemId],
  );

  const handleCopyChip = async (value: string, label: string) => {
    try {
      await navigator.clipboard.writeText(value);
      showToast(`Copied ${label}: ${value}`);
    } catch {
      showToast('Clipboard permission unavailable');
    }
  };

  return (
    <div
      className="min-h-dvh bg-[#0B0E14] text-slate-100 flex flex-col pb-24"
      onDragOver={(e) => {
        e.preventDefault();
        setIsDraggingOver(true);
      }}
      onDragLeave={() => setIsDraggingOver(false)}
      onDrop={(e) => {
        e.preventDefault();
        setIsDraggingOver(false);
        void handleFileSelection(e.dataTransfer.files);
      }}
    >
      {/* Compact Sticky Mobile-First Header (Respects <= 15% mobile height cap) */}
      <header className="sticky top-0 z-30 bg-[#0B0E14]/90 backdrop-blur-md border-b border-white/[0.08]">
        <div className="max-w-7xl mx-auto px-4 sm:px-6 h-14 flex items-center justify-between gap-3">
          <div className="flex items-center gap-2.5 min-w-0">
            <img
              src="/icon.svg"
              alt="RecallVault"
              className="w-7 h-7 rounded-lg shrink-0"
            />
            <span className="text-base sm:text-lg font-bold tracking-tight text-white whitespace-nowrap">
              RecallVault
            </span>
            <span className="hidden sm:inline text-xs text-slate-400 tabular-nums whitespace-nowrap">
              · {items.length} {items.length === 1 ? 'item' : 'items'}
            </span>
          </div>

          <div className="flex items-center gap-2 shrink-0">
            {/* Live AI Status Pill */}
            <div
              className={`min-h-[34px] px-2.5 sm:px-3 rounded-full border text-xs font-medium inline-flex items-center gap-1.5 whitespace-nowrap ${
                modelStatus.phase === 'ready'
                  ? 'bg-emerald-500/10 border-emerald-400/30 text-emerald-300'
                  : modelStatus.phase === 'error'
                    ? 'bg-amber-500/10 border-amber-400/30 text-amber-300'
                    : 'bg-sky-500/10 border-sky-400/30 text-sky-300'
              }`}
              title={modelStatus.message}
            >
              {modelStatus.phase === 'ready' ? (
                <ShieldCheck className="w-3.5 h-3.5 shrink-0" />
              ) : modelStatus.phase === 'error' ? (
                <AlertCircle className="w-3.5 h-3.5 shrink-0" />
              ) : (
                <Loader2 className="w-3.5 h-3.5 animate-spin shrink-0" />
              )}
              <span className="tabular-nums">
                {modelStatus.phase === 'ready'
                  ? 'Offline AI Ready'
                  : modelStatus.phase === 'downloading'
                    ? `Downloading AI Engine... ${modelStatus.progress}%`
                    : modelStatus.message}
              </span>
            </div>

            <div className="hidden sm:block">
              <PWAInstallButton compact />
            </div>

            <button
              type="button"
              onClick={() => setShowSettings(true)}
              className="min-h-[40px] min-w-[40px] rounded-xl bg-white/[0.05] hover:bg-white/[0.1] border border-white/[0.08] flex items-center justify-center text-slate-200 transition-colors"
              aria-label="Vault settings"
            >
              <Settings className="w-4 h-4" />
            </button>
          </div>
        </div>
      </header>

      {/* Main Content Container */}
      <main className="flex-1 w-full max-w-7xl mx-auto px-4 sm:px-6 pt-4 sm:pt-6 space-y-4">
        {/* Offline Connectivity Banner */}
        {!isOnline && (
          <div className="rounded-xl bg-amber-500/10 border border-amber-400/25 px-3.5 py-2 text-xs text-amber-200 flex items-center gap-2">
            <WifiOff className="w-3.5 h-3.5 text-amber-400 shrink-0" />
            <span>Offline Mode — All screenshots, OCR search, and local AI run from device storage.</span>
          </div>
        )}

        {/* Expiring Soon Alert Strip */}
        {expiringItems.length > 0 && (
          <div className="rounded-2xl bg-[#131822] border border-amber-500/25 px-3.5 py-2.5 flex items-center justify-between gap-3 overflow-x-auto no-scrollbar">
            <div className="flex items-center gap-2 shrink-0">
              <CalendarClock className="w-4 h-4 text-amber-400 shrink-0" />
              <span className="text-xs font-semibold text-amber-300 whitespace-nowrap">
                Expiring Soon ({expiringItems.length})
              </span>
            </div>
            <div className="flex items-center gap-2">
              {expiringItems.slice(0, 3).map(({ item, days }) => (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => setSelectedItemId(item.id)}
                  className="min-h-[32px] px-2.5 rounded-lg bg-amber-500/10 hover:bg-amber-500/20 border border-amber-400/25 text-xs text-amber-200 whitespace-nowrap shrink-0 tabular-nums transition-colors"
                >
                  {item.category}: {item.sourceName.replace(/\.[^/.]+$/, '').slice(0, 22)}{' '}
                  ({days < 0 ? 'Expired' : days === 0 ? 'Today' : `${days}d`})
                </button>
              ))}
            </div>
          </div>
        )}

        {/* Search & Filter Controls */}
        <section className="space-y-3">
          <div className="flex flex-col sm:flex-row gap-2.5">
            {/* Natural-Language Search Input */}
            <div className="relative flex-1">
              <Search className="w-4 h-4 text-slate-400 absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
              <input
                type="search"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder="Search by meaning, merchant, PNR, amount, or topic..."
                aria-label="Semantic search screenshots"
                className="w-full min-h-[46px] pl-10 pr-20 rounded-2xl bg-[#131822] border border-white/[0.1] text-sm text-white placeholder:text-slate-500 focus:outline-none focus:border-sky-400 transition-colors"
              />
              <div className="absolute right-2 top-1/2 -translate-y-1/2 flex items-center gap-1">
                {isSearchingEmbed && (
                  <Loader2 className="w-4 h-4 text-sky-400 animate-spin mr-1" />
                )}
                {query && (
                  <button
                    type="button"
                    onClick={() => setQuery('')}
                    className="min-h-[36px] min-w-[36px] rounded-xl text-slate-400 hover:text-white flex items-center justify-center"
                    aria-label="Clear search"
                  >
                    <X className="w-4 h-4" />
                  </button>
                )}
                {SpeechRecCtor && (
                  <button
                    type="button"
                    onClick={toggleVoiceSearch}
                    className={`min-h-[36px] min-w-[36px] rounded-xl flex items-center justify-center transition-colors ${
                      isListening
                        ? 'bg-rose-500/20 text-rose-300'
                        : 'text-slate-400 hover:text-white hover:bg-white/[0.06]'
                    }`}
                    aria-label={isListening ? 'Stop voice search' : 'Voice search'}
                  >
                    {isListening ? <MicOff className="w-4 h-4" /> : <Mic className="w-4 h-4" />}
                  </button>
                )}
              </div>
            </div>

            {/* Sort Selector */}
            <div className="flex items-center gap-2 shrink-0">
              <label htmlFor="sort-select" className="sr-only">
                Sort items
              </label>
              <select
                id="sort-select"
                value={sortBy}
                onChange={(e) => setSortBy(e.target.value as SortOption)}
                className="w-full sm:w-auto min-h-[46px] px-3.5 rounded-2xl bg-[#131822] border border-white/[0.1] text-xs font-medium text-slate-200 focus:outline-none focus:border-sky-400"
              >
                <option value="best_match">Sort: Best Match</option>
                <option value="newest">Sort: Newest</option>
                <option value="amount_desc">Sort: Amount High-to-Low</option>
              </select>
            </div>
          </div>

          {/* Horizontal Scrollable Category Filter Pills */}
          <div className="flex items-center gap-2 overflow-x-auto no-scrollbar pb-0.5">
            {(['All', ...VAULT_CATEGORIES] as const).map((cat) => {
              const active = categoryFilter === cat;
              const count = categoryCounts[cat];
              return (
                <button
                  key={cat}
                  type="button"
                  onClick={() => setCategoryFilter(cat)}
                  className={`min-h-[40px] px-3.5 rounded-xl text-xs font-medium whitespace-nowrap shrink-0 inline-flex items-center gap-1.5 border transition-colors ${
                    active
                      ? 'bg-sky-500 text-slate-950 border-sky-400 font-semibold'
                      : 'bg-[#131822] text-slate-300 border-white/[0.08] hover:border-white/20 hover:text-white'
                  }`}
                >
                  <span>{cat}</span>
                  <span
                    className={`tabular-nums ${
                      active ? 'text-slate-900/80' : 'text-slate-500'
                    }`}
                  >
                    {count}
                  </span>
                </button>
              );
            })}
          </div>
        </section>

        {/* Vault Grid or Empty States */}
        {loadingVault ? (
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4 gap-4 pt-2">
            {Array.from({ length: 4 }).map((_, idx) => (
              <div
                key={idx}
                className="rounded-2xl bg-[#131822] border border-white/[0.06] h-64 animate-pulse"
              />
            ))}
          </div>
        ) : items.length === 0 ? (
          /* First-Run Empty State with Demo Mode */
          <section className="rounded-3xl bg-[#131822] border border-white/[0.08] p-6 sm:p-10 max-w-2xl mx-auto my-6 text-center space-y-6">
            <div className="w-14 h-14 rounded-2xl bg-sky-500/15 border border-sky-400/25 text-sky-400 flex items-center justify-center mx-auto">
              <Cpu className="w-7 h-7" />
            </div>

            <div className="space-y-2">
              <h1 className="text-xl sm:text-2xl font-bold text-white tracking-tight text-balance">
                Private offline memory for your screenshots &amp; receipts
              </h1>
              <p className="text-sm text-slate-400 max-w-lg mx-auto leading-relaxed">
                Every screenshot is OCR-scanned, categorized, and embedded locally in your browser. Zero servers, zero accounts, zero cloud uploads.
              </p>
            </div>

            <div className="flex flex-col sm:flex-row items-stretch sm:items-center justify-center gap-3 pt-1">
              <button
                type="button"
                onClick={() => void handleLoadSamples()}
                disabled={Boolean(queue?.active)}
                className="min-h-[48px] px-5 rounded-2xl bg-sky-500 hover:bg-sky-400 disabled:opacity-50 text-slate-950 font-semibold text-sm inline-flex items-center justify-center gap-2 transition-colors"
              >
                <Sparkles className="w-4 h-4" />
                <span>Load 5 Sample Screenshots</span>
              </button>

              <button
                type="button"
                onClick={() => fileInputRef.current?.click()}
                disabled={Boolean(queue?.active)}
                className="min-h-[48px] px-5 rounded-2xl bg-white/[0.06] hover:bg-white/[0.1] border border-white/10 text-slate-100 font-semibold text-sm inline-flex items-center justify-center gap-2 transition-colors"
              >
                <Upload className="w-4 h-4 text-sky-400" />
                <span>Upload Screenshots</span>
              </button>
            </div>

            <div className="sm:hidden flex justify-center pt-1">
              <PWAInstallButton />
            </div>
          </section>
        ) : rankedResults.length === 0 ? (
          <section className="rounded-2xl bg-[#131822] border border-white/[0.08] p-8 text-center space-y-3 my-4">
            <p className="text-sm font-medium text-slate-200">
              No matching screenshots found{query ? ` for "${query}"` : ''}.
            </p>
            <p className="text-xs text-slate-400">
              {modelStatus.phase !== 'ready' && query
                ? 'Semantic AI model is still downloading — keyword search is active right now.'
                : 'Try broadening your search terms or clearing the category filter.'}
            </p>
            <button
              type="button"
              onClick={() => {
                setQuery('');
                setCategoryFilter('All');
              }}
              className="min-h-[40px] px-4 rounded-xl bg-white/[0.06] hover:bg-white/[0.1] text-xs font-medium text-slate-200"
            >
              Reset Search &amp; Filters
            </button>
          </section>
        ) : (
          <section
            aria-label="Vault items"
            className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4 gap-4"
          >
            {rankedResults.map(({ item, matchScore }) => (
              <VaultCard
                key={item.id}
                item={item}
                matchScore={matchScore}
                onOpen={(opened) => setSelectedItemId(opened.id)}
                onCopyChip={(val, label) => void handleCopyChip(val, label)}
              />
            ))}
          </section>
        )}
      </main>

      {/* Hidden Multi-File + Mobile Camera Picker */}
      <input
        ref={fileInputRef}
        type="file"
        accept="image/*"
        multiple
        onChange={(e) => {
          void handleFileSelection(e.target.files);
          e.target.value = '';
        }}
        className="hidden"
      />

      {/* Floating + Add Screenshots Button (Natural Thumb Zone) */}
      <button
        type="button"
        onClick={() => fileInputRef.current?.click()}
        disabled={Boolean(queue?.active)}
        className="fixed bottom-5 right-5 z-40 min-h-[48px] px-5 rounded-2xl bg-sky-500 hover:bg-sky-400 active:scale-[0.98] disabled:opacity-60 text-slate-950 font-semibold text-sm shadow-xl shadow-sky-950/50 inline-flex items-center gap-2 transition-all"
      >
        <ImagePlus className="w-5 h-5" />
        <span>+ Add Screenshots</span>
      </button>

      {/* Non-Blocking Live Batch Queue Progress Toast */}
      {queue?.active && (
        <div
          role="status"
          aria-live="polite"
          className="fixed bottom-20 left-4 right-4 sm:left-6 sm:right-auto sm:w-80 z-40 rounded-2xl bg-[#161D2B]/95 backdrop-blur-md border border-sky-400/30 p-3.5 shadow-2xl space-y-2"
        >
          <div className="flex items-center justify-between gap-2 text-xs">
            <span className="font-semibold text-white inline-flex items-center gap-1.5">
              <Loader2 className="w-3.5 h-3.5 text-sky-400 animate-spin" />
              Indexing {Math.min(queue.completed + 1, queue.total)} of {queue.total}...
            </span>
            <span className="font-mono text-sky-300 uppercase text-[11px]">
              {queue.stage}
            </span>
          </div>
          <p className="text-[11px] text-slate-400 truncate">{queue.currentName}</p>
          <div className="h-1.5 w-full rounded-full bg-white/[0.08] overflow-hidden">
            <div
              className="h-full rounded-full bg-sky-400 transition-all duration-200"
              style={{
                width: `${Math.round(((queue.completed + 0.35) / queue.total) * 100)}%`,
              }}
            />
          </div>
        </div>
      )}

      {/* Action Feedback Toast */}
      {toast && (
        <div
          role="status"
          className="fixed bottom-6 left-4 sm:left-6 z-40 max-w-[calc(100vw-13rem)] sm:max-w-sm rounded-xl bg-[#161D2B]/95 backdrop-blur-md border border-white/15 px-3.5 py-2.5 text-xs font-medium text-slate-100 shadow-xl inline-flex items-center gap-2"
        >
          <CheckCircle2 className="w-4 h-4 text-emerald-400 shrink-0" />
          <span className="truncate">{toast}</span>
        </div>
      )}

      {/* Drag & Drop Desktop Overlay */}
      {isDraggingOver && (
        <div className="fixed inset-0 z-50 bg-sky-950/60 backdrop-blur-sm border-4 border-dashed border-sky-400 flex items-center justify-center pointer-events-none">
          <div className="rounded-2xl bg-[#0B0E14] border border-sky-400/40 px-6 py-4 text-sm font-semibold text-white">
            Drop screenshots to index locally
          </div>
        </div>
      )}

      {/* Item Detail Modal */}
      {selectedItem && (
        <ItemDetailModal
          item={selectedItem}
          onClose={() => setSelectedItemId(null)}
          onSaveEdits={handleSaveEdits}
          onSaveRedactedImage={handleSaveRedactedImage}
          onDelete={handleDeleteItem}
          onToast={showToast}
        />
      )}

      {/* Settings Sheet */}
      {showSettings && (
        <SettingsSheet
          modelStatus={modelStatus}
          onClose={() => setShowSettings(false)}
          onVaultChanged={reloadVault}
          onToast={showToast}
        />
      )}
    </div>
  );
}
