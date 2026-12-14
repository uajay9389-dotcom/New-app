import React, { useEffect, useRef, useState } from 'react';
import {
  Cpu,
  Download,
  HardDrive,
  RotateCcw,
  Trash2,
  Upload,
  X,
} from 'lucide-react';
import {
  clearAllItems,
  exportVaultBackup,
  getStorageStats,
  importVaultBackup,
  type VaultStorageStats,
} from '../lib/db';
import { formatBytes } from '../lib/imageUtils';
import type { ModelStatus } from '../types/vault';
import { PWAInstallButton } from './PWAInstallButton';

interface SettingsSheetProps {
  modelStatus: ModelStatus;
  onClose: () => void;
  onVaultChanged: () => Promise<void>;
  onToast: (message: string) => void;
}

export const SettingsSheet: React.FC<SettingsSheetProps> = ({
  modelStatus,
  onClose,
  onVaultChanged,
  onToast,
}) => {
  const [stats, setStats] = useState<VaultStorageStats | null>(null);
  const [confirmClear, setConfirmClear] = useState(false);
  const [busy, setBusy] = useState(false);
  const importInputRef = useRef<HTMLInputElement | null>(null);

  const loadStats = async () => {
    const s = await getStorageStats();
    setStats(s);
  };

  useEffect(() => {
    void loadStats();
  }, []);

  const handleExport = async () => {
    setBusy(true);
    try {
      const json = await exportVaultBackup();
      const blob = new Blob([json], { type: 'application/json' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `recallvault-backup-${new Date().toISOString().slice(0, 10)}.json`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(url);
      onToast('Vault JSON backup downloaded');
    } catch {
      onToast('Failed to export backup');
    } finally {
      setBusy(false);
    }
  };

  const handleImport = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setBusy(true);
    try {
      const text = await file.text();
      const count = await importVaultBackup(text);
      await onVaultChanged();
      await loadStats();
      onToast(`Restored ${count} item${count === 1 ? '' : 's'} to Vault`);
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Invalid backup file');
    } finally {
      setBusy(false);
      e.target.value = '';
    }
  };

  const handleClearAll = async () => {
    setBusy(true);
    try {
      await clearAllItems();
      await onVaultChanged();
      await loadStats();
      setConfirmClear(false);
      onToast('All local Vault data cleared');
      onClose();
    } catch {
      onToast('Failed to clear Vault');
    } finally {
      setBusy(false);
    }
  };

  const quotaPct =
    stats?.quotaBytes && stats.usageBytes
      ? Math.min(100, Math.max(1, Math.round((stats.usageBytes / stats.quotaBytes) * 100)))
      : null;

  return (
    <div
      className="fixed inset-0 z-50 flex items-end sm:items-center justify-center bg-black/75 backdrop-blur-sm sm:p-4"
      role="dialog"
      aria-modal="true"
      aria-label="Vault settings"
    >
      <div className="w-full max-w-md rounded-t-3xl sm:rounded-3xl bg-[#131822] border border-white/10 shadow-2xl overflow-hidden">
        <div className="sm:hidden flex justify-center pt-2.5 pb-1">
          <div className="w-10 h-1.5 rounded-full bg-slate-700" />
        </div>

        <div className="flex items-center justify-between px-5 py-4 border-b border-white/[0.08]">
          <h2 className="text-base font-semibold text-white">Vault &amp; Offline AI Settings</h2>
          <button
            type="button"
            onClick={onClose}
            className="min-h-[40px] min-w-[40px] -mr-1 rounded-xl bg-white/[0.05] hover:bg-white/[0.1] flex items-center justify-center text-slate-300"
            aria-label="Close settings"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        <div className="p-5 space-y-5 max-h-[80dvh] overflow-y-auto">
          {/* Storage Usage */}
          <section className="rounded-2xl bg-[#0B0E14] border border-white/[0.08] p-4 space-y-3">
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-2 text-sm font-semibold text-white">
                <HardDrive className="w-4 h-4 text-sky-400" />
                <span>Local IndexedDB Storage</span>
              </div>
              <span className="text-xs font-mono tabular-nums text-sky-300">
                {stats ? formatBytes(stats.vaultBytes) : '...'}
              </span>
            </div>

            <div className="text-xs text-slate-400 flex items-center justify-between tabular-nums">
              <span>{stats ? `${stats.itemCount} stored item${stats.itemCount === 1 ? '' : 's'}` : 'Calculating...'}</span>
              {stats?.quotaBytes ? (
                <span>
                  Total origin cache {formatBytes(stats.usageBytes ?? 0)} / {formatBytes(stats.quotaBytes)}
                </span>
              ) : null}
            </div>

            {quotaPct !== null && (
              <div className="h-1.5 w-full rounded-full bg-white/[0.06] overflow-hidden">
                <div
                  className="h-full rounded-full bg-sky-400 transition-all duration-300"
                  style={{ width: `${quotaPct}%` }}
                />
              </div>
            )}
          </section>

          {/* AI Engine Status */}
          <section className="rounded-2xl bg-[#0B0E14] border border-white/[0.08] p-4 space-y-2.5">
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-2 text-sm font-semibold text-white">
                <Cpu className="w-4 h-4 text-emerald-400" />
                <span>On-Device AI Models</span>
              </div>
              <span
                className={`text-xs font-medium ${
                  modelStatus.phase === 'ready'
                    ? 'text-emerald-400'
                    : modelStatus.phase === 'error'
                      ? 'text-amber-400'
                      : 'text-sky-400'
                }`}
              >
                {modelStatus.phase === 'ready' ? 'Cached & Ready' : modelStatus.message}
              </span>
            </div>

            <div className="text-xs text-slate-400 space-y-1">
              <div className="flex justify-between">
                <span>Embeddings</span>
                <span className="font-mono text-slate-200">
                  all-MiniLM-L6-v2 ({modelStatus.backend ? modelStatus.backend.toUpperCase() : 'WASM'})
                </span>
              </div>
              <div className="flex justify-between">
                <span>OCR Engine</span>
                <span className="font-mono text-slate-200">
                  Tesseract.js (eng){modelStatus.ocrReady ? ' · Warmed' : ''}
                </span>
              </div>
            </div>
          </section>

          {/* Install PWA */}
          <PWAInstallButton />

          {/* Export & Import */}
          <section className="space-y-2.5">
            <h3 className="text-xs font-medium text-slate-400">Backup &amp; Portability</h3>
            <div className="grid grid-cols-2 gap-2.5">
              <button
                type="button"
                onClick={() => void handleExport()}
                disabled={busy || (stats?.itemCount ?? 0) === 0}
                className="min-h-[44px] px-3 rounded-xl bg-white/[0.06] hover:bg-white/[0.1] disabled:opacity-40 border border-white/10 text-xs font-semibold text-slate-100 flex items-center justify-center gap-1.5 transition-colors"
              >
                <Download className="w-4 h-4 text-sky-400" />
                <span>Export JSON</span>
              </button>

              <button
                type="button"
                onClick={() => importInputRef.current?.click()}
                disabled={busy}
                className="min-h-[44px] px-3 rounded-xl bg-white/[0.06] hover:bg-white/[0.1] disabled:opacity-40 border border-white/10 text-xs font-semibold text-slate-100 flex items-center justify-center gap-1.5 transition-colors"
              >
                <Upload className="w-4 h-4 text-emerald-400" />
                <span>Import JSON</span>
              </button>
              <input
                ref={importInputRef}
                type="file"
                accept="application/json,.json"
                onChange={(e) => void handleImport(e)}
                className="hidden"
              />
            </div>
          </section>

          {/* Clear All Data */}
          <section className="pt-2 border-t border-white/[0.08]">
            {!confirmClear ? (
              <button
                type="button"
                onClick={() => setConfirmClear(true)}
                disabled={busy || (stats?.itemCount ?? 0) === 0}
                className="w-full min-h-[44px] px-4 rounded-xl bg-rose-500/10 hover:bg-rose-500/20 disabled:opacity-40 border border-rose-500/25 text-xs font-semibold text-rose-300 flex items-center justify-center gap-2 transition-colors"
              >
                <Trash2 className="w-4 h-4" />
                <span>Clear All Vault Data</span>
              </button>
            ) : (
              <div className="rounded-2xl bg-rose-500/10 border border-rose-500/30 p-3.5 space-y-3">
                <p className="text-xs text-rose-200 leading-relaxed">
                  This permanently deletes all screenshots, OCR text, and local embeddings from this device.
                </p>
                <div className="grid grid-cols-2 gap-2">
                  <button
                    type="button"
                    onClick={() => setConfirmClear(false)}
                    className="min-h-[40px] rounded-xl bg-white/[0.08] text-xs font-medium text-slate-200"
                  >
                    Cancel
                  </button>
                  <button
                    type="button"
                    onClick={() => void handleClearAll()}
                    disabled={busy}
                    className="min-h-[40px] rounded-xl bg-rose-500 hover:bg-rose-400 text-xs font-semibold text-white flex items-center justify-center gap-1.5"
                  >
                    {busy ? <RotateCcw className="w-3.5 h-3.5 animate-spin" /> : null}
                    <span>Yes, Delete All</span>
                  </button>
                </div>
              </div>
            )}
          </section>
        </div>
      </div>
    </div>
  );
};
