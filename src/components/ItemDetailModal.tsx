import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  Calendar,
  Check,
  Copy,
  Download,
  Eraser,
  EyeOff,
  Maximize2,
  RotateCcw,
  Save,
  Share2,
  ShieldAlert,
  Trash2,
  Undo2,
  X,
  ZoomIn,
  ZoomOut,
} from 'lucide-react';
import { processImageFile } from '../lib/imageUtils';
import { VAULT_CATEGORIES, type VaultCategory, type VaultItem } from '../types/vault';

interface RedactRect {
  x: number; // normalized 0..1
  y: number;
  w: number;
  h: number;
  mode: 'blackout' | 'blur';
}

interface ItemDetailModalProps {
  item: VaultItem;
  onClose: () => void;
  onSaveEdits: (
    itemId: string,
    updates: {
      ocrText: string;
      userNote: string;
      category: VaultCategory;
      expiryDate: string | null;
    },
  ) => Promise<void>;
  onSaveRedactedImage: (itemId: string, newBlob: Blob) => Promise<void>;
  onDelete: (itemId: string) => Promise<void>;
  onToast: (message: string) => void;
}

export const ItemDetailModal: React.FC<ItemDetailModalProps> = ({
  item,
  onClose,
  onSaveEdits,
  onSaveRedactedImage,
  onDelete,
  onToast,
}) => {
  const [imageUrl, setImageUrl] = useState('');
  const [ocrText, setOcrText] = useState(item.ocrText);
  const [userNote, setUserNote] = useState(item.userNote);
  const [category, setCategory] = useState<VaultCategory>(item.category);
  const [expiryDate, setExpiryDate] = useState(item.expiryDate ?? '');
  const [savingEdits, setSavingEdits] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);

  // Zoom & Pan state
  const [zoom, setZoom] = useState(1);
  const [pan, setPan] = useState({ x: 0, y: 0 });
  const panStartRef = useRef<{ x: number; y: number; panX: number; panY: number } | null>(null);
  const pinchStartRef = useRef<{ dist: number; zoom: number } | null>(null);

  // Redact Tool state
  const [redactMode, setRedactMode] = useState(false);
  const [redactStyle, setRedactStyle] = useState<'blackout' | 'blur'>('blackout');
  const [rects, setRects] = useState<RedactRect[]>([]);
  const [draftRect, setDraftRect] = useState<RedactRect | null>(null);
  const [applyingRedact, setApplyingRedact] = useState(false);
  const drawStartRef = useRef<{ x: number; y: number } | null>(null);
  const previewStageRef = useRef<HTMLDivElement | null>(null);
  const imgRef = useRef<HTMLImageElement | null>(null);

  useEffect(() => {
    const url = URL.createObjectURL(item.imageBlob);
    setImageUrl(url);
    return () => URL.revokeObjectURL(url);
  }, [item.imageBlob]);

  useEffect(() => {
    setOcrText(item.ocrText);
    setUserNote(item.userNote);
    setCategory(item.category);
    setExpiryDate(item.expiryDate ?? '');
  }, [item]);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [onClose]);

  const hasUnsavedMeta =
    ocrText !== item.ocrText ||
    userNote !== item.userNote ||
    category !== item.category ||
    (expiryDate || null) !== item.expiryDate;

  const detectedSummary = [item.entities.primaryAmount, ...item.entities.referenceIds]
    .filter(Boolean)
    .join(' · ');

  const copyToClipboard = async (text: string, label: string) => {
    if (!text.trim()) {
      onToast(`No ${label.toLowerCase()} available to copy`);
      return;
    }
    try {
      await navigator.clipboard.writeText(text);
      onToast(`${label} copied`);
    } catch {
      onToast('Clipboard access unavailable');
    }
  };

  const handleSaveMetadata = async () => {
    setSavingEdits(true);
    try {
      await onSaveEdits(item.id, {
        ocrText,
        userNote,
        category,
        expiryDate: expiryDate.trim() ? expiryDate.trim() : null,
      });
      onToast('Saved & re-indexed locally');
    } finally {
      setSavingEdits(false);
    }
  };

  // Zoom / Pan Handlers
  const clampZoom = (z: number) => Math.max(1, Math.min(4, Number(z.toFixed(2))));

  const handleZoomIn = () => {
    setRedactMode(false);
    setZoom((z) => clampZoom(z + 0.5));
  };

  const handleZoomOut = () => {
    setZoom((z) => {
      const next = clampZoom(z - 0.5);
      if (next === 1) setPan({ x: 0, y: 0 });
      return next;
    });
  };

  const handleResetZoom = () => {
    setZoom(1);
    setPan({ x: 0, y: 0 });
  };

  const getNormalizedPoint = useCallback((clientX: number, clientY: number) => {
    const el = imgRef.current;
    if (!el) return null;
    const rect = el.getBoundingClientRect();
    if (rect.width === 0 || rect.height === 0) return null;
    const x = Math.max(0, Math.min(1, (clientX - rect.left) / rect.width));
    const y = Math.max(0, Math.min(1, (clientY - rect.top) / rect.height));
    return { x, y };
  }, []);

  const handlePointerDown = (e: React.PointerEvent) => {
    if (redactMode) {
      e.currentTarget.setPointerCapture(e.pointerId);
      const pt = getNormalizedPoint(e.clientX, e.clientY);
      if (!pt) return;
      drawStartRef.current = pt;
      setDraftRect({ x: pt.x, y: pt.y, w: 0, h: 0, mode: redactStyle });
      return;
    }

    if (zoom > 1) {
      e.currentTarget.setPointerCapture(e.pointerId);
      panStartRef.current = {
        x: e.clientX,
        y: e.clientY,
        panX: pan.x,
        panY: pan.y,
      };
    }
  };

  const handlePointerMove = (e: React.PointerEvent) => {
    if (redactMode && drawStartRef.current) {
      const pt = getNormalizedPoint(e.clientX, e.clientY);
      if (!pt) return;
      const sx = drawStartRef.current.x;
      const sy = drawStartRef.current.y;
      setDraftRect({
        x: Math.min(sx, pt.x),
        y: Math.min(sy, pt.y),
        w: Math.abs(pt.x - sx),
        h: Math.abs(pt.y - sy),
        mode: redactStyle,
      });
      return;
    }

    if (!redactMode && panStartRef.current && zoom > 1) {
      const dx = e.clientX - panStartRef.current.x;
      const dy = e.clientY - panStartRef.current.y;
      setPan({
        x: panStartRef.current.panX + dx,
        y: panStartRef.current.panY + dy,
      });
    }
  };

  const handlePointerUp = () => {
    if (redactMode && draftRect) {
      if (draftRect.w > 0.015 && draftRect.h > 0.015) {
        setRects((prev) => [...prev, draftRect]);
      }
      setDraftRect(null);
      drawStartRef.current = null;
    }
    panStartRef.current = null;
  };

  const handleTouchStart = (e: React.TouchEvent) => {
    if (redactMode) return;
    if (e.touches.length === 2) {
      const dx = e.touches[0].clientX - e.touches[1].clientX;
      const dy = e.touches[0].clientY - e.touches[1].clientY;
      pinchStartRef.current = { dist: Math.hypot(dx, dy), zoom };
    }
  };

  const handleTouchMove = (e: React.TouchEvent) => {
    if (redactMode) return;
    if (e.touches.length === 2 && pinchStartRef.current) {
      const dx = e.touches[0].clientX - e.touches[1].clientX;
      const dy = e.touches[0].clientY - e.touches[1].clientY;
      const dist = Math.hypot(dx, dy);
      const nextZoom = clampZoom(pinchStartRef.current.zoom * (dist / pinchStartRef.current.dist));
      setZoom(nextZoom);
      if (nextZoom === 1) setPan({ x: 0, y: 0 });
    }
  };

  const handleTouchEnd = () => {
    pinchStartRef.current = null;
  };

  const renderRedactedCanvasBlob = async (): Promise<Blob> => {
    const bitmap = await createImageBitmap(item.imageBlob);
    const canvas = document.createElement('canvas');
    canvas.width = bitmap.width;
    canvas.height = bitmap.height;
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('Canvas unavailable');

    ctx.drawImage(bitmap, 0, 0);

    for (const r of rects) {
      const rx = Math.round(r.x * canvas.width);
      const ry = Math.round(r.y * canvas.height);
      const rw = Math.max(4, Math.round(r.w * canvas.width));
      const rh = Math.max(4, Math.round(r.h * canvas.height));

      if (r.mode === 'blackout') {
        ctx.fillStyle = '#000000';
        ctx.fillRect(rx, ry, rw, rh);
      } else {
        // Irreversible pixelation + blur pass so sensitive numbers cannot be recovered
        const block = Math.max(10, Math.round(Math.min(rw, rh) * 0.28));
        const off = document.createElement('canvas');
        off.width = Math.max(1, Math.floor(rw / block));
        off.height = Math.max(1, Math.floor(rh / block));
        const offCtx = off.getContext('2d');
        if (offCtx) {
          offCtx.drawImage(canvas, rx, ry, rw, rh, 0, 0, off.width, off.height);
          ctx.save();
          ctx.imageSmoothingEnabled = false;
          ctx.drawImage(off, 0, 0, off.width, off.height, rx, ry, rw, rh);
          ctx.fillStyle = 'rgba(15, 23, 42, 0.25)';
          ctx.fillRect(rx, ry, rw, rh);
          ctx.restore();
        }
      }
    }

    bitmap.close();

    return new Promise((resolve, reject) => {
      canvas.toBlob(
        (b) => (b ? resolve(b) : reject(new Error('Failed to render redacted image'))),
        'image/jpeg',
        0.9,
      );
    });
  };

  const handleApplyRedaction = async () => {
    if (rects.length === 0) return;
    setApplyingRedact(true);
    try {
      const rawRedacted = await renderRedactedCanvasBlob();
      const processed = await processImageFile(rawRedacted);
      await onSaveRedactedImage(item.id, processed.imageBlob);
      setRects([]);
      setRedactMode(false);
      onToast('Privacy redactions saved permanently');
    } catch {
      onToast('Failed to apply redaction');
    } finally {
      setApplyingRedact(false);
    }
  };

  const handleShareOrDownloadCleanImage = async () => {
    try {
      const blobToExport = rects.length > 0 ? await renderRedactedCanvasBlob() : item.imageBlob;
      const safeName = (item.sourceName || 'recallvault-item').replace(/\.[^/.]+$/, '') + '-clean.jpg';
      const file = new File([blobToExport], safeName, { type: 'image/jpeg' });

      if (navigator.share && navigator.canShare && navigator.canShare({ files: [file] })) {
        await navigator.share({
          files: [file],
          title: 'RecallVault Shared Screenshot',
        });
        return;
      }

      const dlUrl = URL.createObjectURL(blobToExport);
      const a = document.createElement('a');
      a.href = dlUrl;
      a.download = safeName;
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(dlUrl);
      onToast('Clean image downloaded');
    } catch {
      onToast('Export cancelled');
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-end sm:items-center justify-center bg-black/80 backdrop-blur-md sm:p-6"
      role="dialog"
      aria-modal="true"
      aria-label="Screenshot details"
    >
      <div className="relative w-full max-w-5xl max-h-[94dvh] sm:max-h-[90vh] flex flex-col lg:flex-row rounded-t-3xl sm:rounded-3xl bg-[#111621] border border-white/10 shadow-2xl overflow-hidden">
        {/* Top Mobile Drag Handle */}
        <div className="sm:hidden flex justify-center pt-2.5 pb-1 shrink-0 bg-[#0D1119]">
          <div className="w-10 h-1.5 rounded-full bg-slate-700" />
        </div>

        {/* Left / Top Image Stage */}
        <div className="relative flex-1 min-h-[38vh] lg:min-h-[540px] bg-[#090C12] flex flex-col border-b lg:border-b-0 lg:border-r border-white/[0.08]">
          {/* Stage Controls Bar */}
          <div className="flex items-center justify-between gap-2 px-3 py-2.5 border-b border-white/[0.08] bg-[#0D1119]/90 backdrop-blur-md z-10">
            <div className="flex items-center gap-1.5">
              <button
                type="button"
                onClick={() => {
                  const next = !redactMode;
                  setRedactMode(next);
                  if (next) handleResetZoom();
                }}
                className={`min-h-[38px] px-3 rounded-xl text-xs font-semibold flex items-center gap-1.5 border transition-colors ${
                  redactMode
                    ? 'bg-amber-500 text-slate-950 border-amber-400'
                    : 'bg-white/[0.05] text-slate-200 border-white/10 hover:bg-white/[0.1]'
                }`}
              >
                <EyeOff className="w-3.5 h-3.5" />
                <span>{redactMode ? 'Redacting' : 'Privacy Redact'}</span>
              </button>

              {redactMode && (
                <div className="flex items-center gap-1 bg-white/[0.04] p-0.5 rounded-xl border border-white/10">
                  <button
                    type="button"
                    onClick={() => setRedactStyle('blackout')}
                    className={`min-h-[32px] px-2.5 rounded-lg text-xs font-medium transition-colors ${
                      redactStyle === 'blackout'
                        ? 'bg-slate-100 text-slate-950'
                        : 'text-slate-300 hover:text-white'
                    }`}
                  >
                    Blackout
                  </button>
                  <button
                    type="button"
                    onClick={() => setRedactStyle('blur')}
                    className={`min-h-[32px] px-2.5 rounded-lg text-xs font-medium transition-colors ${
                      redactStyle === 'blur'
                        ? 'bg-slate-100 text-slate-950'
                        : 'text-slate-300 hover:text-white'
                    }`}
                  >
                    Blur
                  </button>
                </div>
              )}
            </div>

            <div className="flex items-center gap-1">
              {!redactMode ? (
                <>
                  <button
                    type="button"
                    onClick={handleZoomOut}
                    disabled={zoom <= 1}
                    className="min-h-[38px] min-w-[38px] rounded-xl bg-white/[0.05] hover:bg-white/[0.1] disabled:opacity-40 flex items-center justify-center text-slate-200"
                    aria-label="Zoom out"
                  >
                    <ZoomOut className="w-4 h-4" />
                  </button>
                  <span className="px-1.5 text-xs font-mono tabular-nums text-slate-400 hidden sm:inline">
                    {Math.round(zoom * 100)}%
                  </span>
                  <button
                    type="button"
                    onClick={handleZoomIn}
                    disabled={zoom >= 4}
                    className="min-h-[38px] min-w-[38px] rounded-xl bg-white/[0.05] hover:bg-white/[0.1] disabled:opacity-40 flex items-center justify-center text-slate-200"
                    aria-label="Zoom in"
                  >
                    <ZoomIn className="w-4 h-4" />
                  </button>
                  {zoom > 1 && (
                    <button
                      type="button"
                      onClick={handleResetZoom}
                      className="min-h-[38px] min-w-[38px] rounded-xl bg-white/[0.05] hover:bg-white/[0.1] flex items-center justify-center text-slate-200"
                      aria-label="Reset zoom"
                    >
                      <Maximize2 className="w-4 h-4" />
                    </button>
                  )}
                </>
              ) : (
                <>
                  <button
                    type="button"
                    onClick={() => setRects((prev) => prev.slice(0, -1))}
                    disabled={rects.length === 0}
                    className="min-h-[38px] px-2.5 rounded-xl bg-white/[0.05] hover:bg-white/[0.1] disabled:opacity-40 text-xs text-slate-200 flex items-center gap-1"
                  >
                    <Undo2 className="w-3.5 h-3.5" />
                    <span className="hidden sm:inline">Undo</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => setRects([])}
                    disabled={rects.length === 0}
                    className="min-h-[38px] px-2.5 rounded-xl bg-white/[0.05] hover:bg-white/[0.1] disabled:opacity-40 text-xs text-slate-200 flex items-center gap-1"
                  >
                    <Eraser className="w-3.5 h-3.5" />
                    <span className="hidden sm:inline">Clear</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => void handleApplyRedaction()}
                    disabled={rects.length === 0 || applyingRedact}
                    className="min-h-[38px] px-3 rounded-xl bg-emerald-500 hover:bg-emerald-400 disabled:opacity-40 text-slate-950 text-xs font-semibold flex items-center gap-1"
                  >
                    <Check className="w-3.5 h-3.5" />
                    <span>{applyingRedact ? 'Saving...' : 'Save Redacted'}</span>
                  </button>
                </>
              )}

              <button
                type="button"
                onClick={onClose}
                className="lg:hidden min-h-[38px] min-w-[38px] ml-1 rounded-xl bg-white/[0.05] hover:bg-white/[0.1] flex items-center justify-center text-slate-300"
                aria-label="Close detail modal"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
          </div>

          {/* Redaction Hint Strip */}
          {redactMode && (
            <div className="px-3 py-1.5 bg-amber-500/10 border-b border-amber-500/20 text-xs text-amber-200 flex items-center justify-between gap-2">
              <span className="flex items-center gap-1.5">
                <ShieldAlert className="w-3.5 h-3.5 text-amber-400 shrink-0" />
                Drag rectangles over sensitive digits, phone numbers, or addresses.
              </span>
              <span className="font-mono tabular-nums text-amber-300 shrink-0">
                {rects.length} mask{rects.length === 1 ? '' : 's'}
              </span>
            </div>
          )}

          {/* Interactive Image Canvas Container */}
          <div
            ref={previewStageRef}
            onPointerDown={handlePointerDown}
            onPointerMove={handlePointerMove}
            onPointerUp={handlePointerUp}
            onPointerCancel={handlePointerUp}
            onTouchStart={handleTouchStart}
            onTouchMove={handleTouchMove}
            onTouchEnd={handleTouchEnd}
            onDoubleClick={() => {
              if (redactMode) return;
              if (zoom > 1) handleResetZoom();
              else setZoom(2);
            }}
            className={`relative flex-1 overflow-hidden flex items-center justify-center p-3 select-none ${
              redactMode ? 'touch-none cursor-crosshair' : zoom > 1 ? 'touch-none cursor-grab active:cursor-grabbing' : 'cursor-zoom-in'
            }`}
          >
            <div
              className="relative inline-flex items-center justify-center max-w-full max-h-full transition-transform duration-75"
              style={{
                transform: `translate(${pan.x}px, ${pan.y}px) scale(${zoom})`,
              }}
            >
              {imageUrl && (
                <img
                  ref={imgRef}
                  src={imageUrl}
                  alt={item.sourceName}
                  draggable={false}
                  referrerPolicy="no-referrer"
                  className="max-h-[44vh] lg:max-h-[76vh] max-w-full object-contain rounded-lg shadow-lg"
                />
              )}

              {/* Live Redaction Rectangles */}
              {rects.map((r, idx) => (
                <div
                  key={idx}
                  className={`absolute pointer-events-none rounded-[2px] ${
                    r.mode === 'blackout'
                      ? 'bg-black border border-white/30'
                      : 'backdrop-blur-md bg-slate-900/60 border border-sky-300/40'
                  }`}
                  style={{
                    left: `${r.x * 100}%`,
                    top: `${r.y * 100}%`,
                    width: `${r.w * 100}%`,
                    height: `${r.h * 100}%`,
                  }}
                />
              ))}

              {draftRect && (
                <div
                  className={`absolute pointer-events-none border-2 border-dashed border-amber-400 ${
                    draftRect.mode === 'blackout' ? 'bg-black/85' : 'backdrop-blur-md bg-slate-900/50'
                  }`}
                  style={{
                    left: `${draftRect.x * 100}%`,
                    top: `${draftRect.y * 100}%`,
                    width: `${draftRect.w * 100}%`,
                    height: `${draftRect.h * 100}%`,
                  }}
                />
              )}
            </div>
          </div>
        </div>

        {/* Right / Bottom Metadata & Actions Drawer */}
        <div className="w-full lg:w-[410px] shrink-0 flex flex-col max-h-[52dvh] lg:max-h-none overflow-y-auto bg-[#131822]">
          {/* Desktop Close Header */}
          <div className="hidden lg:flex items-center justify-between px-5 py-4 border-b border-white/[0.08]">
            <div className="min-w-0">
              <h2 className="text-base font-semibold text-white truncate">{item.sourceName}</h2>
              <p className="text-xs text-slate-400 tabular-nums mt-0.5">
                {item.width} × {item.height} · Added {new Date(item.createdAt).toLocaleString()}
              </p>
            </div>
            <button
              type="button"
              onClick={onClose}
              className="min-h-[40px] min-w-[40px] rounded-xl bg-white/[0.05] hover:bg-white/[0.1] flex items-center justify-center text-slate-300"
              aria-label="Close modal"
            >
              <X className="w-5 h-5" />
            </button>
          </div>

          <div className="p-4 sm:p-5 space-y-5 flex-1">
            {/* Quick One-Tap Copy & Share Buttons */}
            <div className="grid grid-cols-2 gap-2">
              <button
                type="button"
                onClick={() => void copyToClipboard(ocrText, 'Extracted text')}
                className="min-h-[42px] px-3 rounded-xl bg-white/[0.06] hover:bg-white/[0.1] border border-white/10 text-xs font-semibold text-slate-100 flex items-center justify-center gap-1.5 transition-colors"
              >
                <Copy className="w-3.5 h-3.5 text-sky-400" />
                <span>Copy Text</span>
              </button>

              <button
                type="button"
                onClick={() =>
                  void copyToClipboard(
                    detectedSummary || item.entities.dates[0] || '',
                    'Detected ID / Amount',
                  )
                }
                disabled={!detectedSummary && item.entities.dates.length === 0}
                className="min-h-[42px] px-3 rounded-xl bg-white/[0.06] hover:bg-white/[0.1] disabled:opacity-40 border border-white/10 text-xs font-semibold text-slate-100 flex items-center justify-center gap-1.5 transition-colors"
              >
                <Copy className="w-3.5 h-3.5 text-emerald-400" />
                <span className="truncate">Copy ID / Amount</span>
              </button>
            </div>

            {/* Detected Entity Chips */}
            {(item.entities.amounts.length > 0 ||
              item.entities.referenceIds.length > 0 ||
              item.entities.dates.length > 0) && (
              <div className="space-y-2">
                <label className="block text-xs font-medium text-slate-400">
                  Detected Entities (tap to copy)
                </label>
                <div className="flex flex-wrap gap-1.5">
                  {item.entities.amounts.map((amt) => (
                    <button
                      key={`amt-${amt}`}
                      type="button"
                      onClick={() => void copyToClipboard(amt, 'Amount')}
                      className="min-h-[32px] px-2.5 py-1 rounded-lg bg-sky-500/10 border border-sky-400/25 text-sky-300 text-xs font-mono tabular-nums hover:bg-sky-500/20"
                    >
                      {amt}
                    </button>
                  ))}
                  {item.entities.referenceIds.map((id) => (
                    <button
                      key={`id-${id}`}
                      type="button"
                      onClick={() => void copyToClipboard(id, 'Reference ID')}
                      className="min-h-[32px] px-2.5 py-1 rounded-lg bg-white/[0.05] border border-white/10 text-slate-200 text-xs font-mono tabular-nums hover:bg-white/[0.1]"
                    >
                      {id}
                    </button>
                  ))}
                  {item.entities.dates.map((dt) => (
                    <button
                      key={`dt-${dt}`}
                      type="button"
                      onClick={() => void copyToClipboard(dt, 'Date')}
                      className="min-h-[32px] px-2.5 py-1 rounded-lg bg-white/[0.05] border border-white/10 text-slate-300 text-xs font-mono tabular-nums hover:bg-white/[0.1]"
                    >
                      {dt}
                    </button>
                  ))}
                </div>
              </div>
            )}

            {/* Category & Expiry Date Row */}
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div className="space-y-1.5">
                <label htmlFor="detail-category" className="block text-xs font-medium text-slate-400">
                  Category
                </label>
                <select
                  id="detail-category"
                  value={category}
                  onChange={(e) => setCategory(e.target.value as VaultCategory)}
                  className="w-full min-h-[42px] px-3 rounded-xl bg-[#0B0E14] border border-white/10 text-sm text-slate-100 focus:outline-none focus:border-sky-400"
                >
                  {VAULT_CATEGORIES.map((cat) => (
                    <option key={cat} value={cat}>
                      {cat}
                    </option>
                  ))}
                </select>
              </div>

              <div className="space-y-1.5">
                <label htmlFor="detail-expiry" className="flex items-center justify-between text-xs font-medium text-slate-400">
                  <span className="inline-flex items-center gap-1">
                    <Calendar className="w-3.5 h-3.5" />
                    Expiry / Reminder Date
                  </span>
                  {expiryDate && (
                    <button
                      type="button"
                      onClick={() => setExpiryDate('')}
                      className="text-sky-400 hover:text-sky-300"
                    >
                      Clear
                    </button>
                  )}
                </label>
                <input
                  id="detail-expiry"
                  type="date"
                  value={expiryDate}
                  onChange={(e) => setExpiryDate(e.target.value)}
                  className="w-full min-h-[42px] px-3 rounded-xl bg-[#0B0E14] border border-white/10 text-sm text-slate-100 font-mono tabular-nums focus:outline-none focus:border-sky-400"
                />
              </div>
            </div>

            {/* Optional User Note */}
            <div className="space-y-1.5">
              <label htmlFor="detail-note" className="block text-xs font-medium text-slate-400">
                Personal Note (indexed for semantic search)
              </label>
              <input
                id="detail-note"
                type="text"
                value={userNote}
                onChange={(e) => setUserNote(e.target.value)}
                placeholder="e.g., Reimbursable Q4 client breakfast..."
                className="w-full min-h-[42px] px-3 rounded-xl bg-[#0B0E14] border border-white/10 text-sm text-slate-100 placeholder:text-slate-600 focus:outline-none focus:border-sky-400"
              />
            </div>

            {/* Editable OCR Text */}
            <div className="space-y-1.5">
              <label htmlFor="detail-ocr" className="block text-xs font-medium text-slate-400">
                Extracted OCR Text (editable)
              </label>
              <textarea
                id="detail-ocr"
                rows={6}
                value={ocrText}
                onChange={(e) => setOcrText(e.target.value)}
                placeholder="Extracted screenshot text..."
                className="w-full p-3 rounded-xl bg-[#0B0E14] border border-white/10 text-xs font-mono leading-relaxed text-slate-200 placeholder:text-slate-600 focus:outline-none focus:border-sky-400 resize-y"
              />
            </div>

            {/* Save Edits CTA */}
            <button
              type="button"
              onClick={() => void handleSaveMetadata()}
              disabled={!hasUnsavedMeta || savingEdits}
              className="w-full min-h-[44px] px-4 rounded-xl bg-sky-500 hover:bg-sky-400 disabled:opacity-40 disabled:hover:bg-sky-500 text-slate-950 font-semibold text-sm flex items-center justify-center gap-2 transition-colors"
            >
              {savingEdits ? (
                <>
                  <RotateCcw className="w-4 h-4 animate-spin" />
                  <span>Re-computing AI Embedding...</span>
                </>
              ) : (
                <>
                  <Save className="w-4 h-4" />
                  <span>{hasUnsavedMeta ? 'Save Changes & Re-Index' : 'All Changes Saved'}</span>
                </>
              )}
            </button>

            {/* Share / Download Clean Image & Delete */}
            <div className="pt-2 border-t border-white/[0.08] flex items-center justify-between gap-2">
              <button
                type="button"
                onClick={() => void handleShareOrDownloadCleanImage()}
                className="min-h-[42px] px-3.5 rounded-xl bg-white/[0.05] hover:bg-white/[0.1] border border-white/10 text-xs font-medium text-slate-200 flex items-center gap-1.5 transition-colors"
              >
                {typeof navigator !== 'undefined' && typeof navigator.share === 'function' ? (
                  <Share2 className="w-3.5 h-3.5 text-sky-400" />
                ) : (
                  <Download className="w-3.5 h-3.5 text-sky-400" />
                )}
                <span>Export Clean Image</span>
              </button>

              {!confirmDelete ? (
                <button
                  type="button"
                  onClick={() => setConfirmDelete(true)}
                  className="min-h-[42px] px-3.5 rounded-xl bg-rose-500/10 hover:bg-rose-500/20 border border-rose-500/25 text-xs font-medium text-rose-300 flex items-center gap-1.5 transition-colors"
                >
                  <Trash2 className="w-3.5 h-3.5" />
                  <span>Delete Item</span>
                </button>
              ) : (
                <div className="flex items-center gap-1.5">
                  <button
                    type="button"
                    onClick={() => setConfirmDelete(false)}
                    className="min-h-[40px] px-3 rounded-xl bg-white/[0.06] text-xs text-slate-300"
                  >
                    Cancel
                  </button>
                  <button
                    type="button"
                    onClick={() => void onDelete(item.id)}
                    className="min-h-[40px] px-3 rounded-xl bg-rose-500 hover:bg-rose-400 text-xs font-semibold text-white"
                  >
                    Confirm Delete
                  </button>
                </div>
              )}
            </div>
          </div>
        </div>
      </div>
    </div>
  );
};
