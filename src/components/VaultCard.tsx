import React, { useEffect, useState } from 'react';
import { CalendarClock, Check, Copy } from 'lucide-react';
import type { VaultItem } from '../types/vault';

interface VaultCardProps {
  item: VaultItem;
  matchScore: number | null;
  onOpen: (item: VaultItem) => void;
  onCopyChip: (value: string, label: string) => void;
}

function getDaysUntil(dateStr: string | null): number | null {
  if (!dateStr) return null;
  const target = new Date(`${dateStr}T00:00:00`);
  if (Number.isNaN(target.getTime())) return null;
  const today = new Date();
  today.setHours(0, 0, 0, 0);
  return Math.round((target.getTime() - today.getTime()) / (1000 * 60 * 60 * 24));
}

function formatShortDate(timestamp: number): string {
  return new Date(timestamp).toLocaleDateString(undefined, {
    month: 'short',
    day: 'numeric',
  });
}

export const VaultCard: React.FC<VaultCardProps> = ({
  item,
  matchScore,
  onOpen,
  onCopyChip,
}) => {
  const [thumbUrl, setThumbUrl] = useState<string>('');
  const [copiedValue, setCopiedValue] = useState<string | null>(null);

  useEffect(() => {
    const url = URL.createObjectURL(item.thumbnailBlob);
    setThumbUrl(url);
    return () => URL.revokeObjectURL(url);
  }, [item.thumbnailBlob]);

  const daysUntil = getDaysUntil(item.expiryDate);
  const isExpiringSoon = daysUntil !== null && daysUntil >= 0 && daysUntil <= 14;
  const isExpired = daysUntil !== null && daysUntil < 0;

  const snippet = (item.userNote || item.ocrText || item.sourceName)
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 110);

  const handleChipClick = (e: React.MouseEvent, value: string, label: string) => {
    e.stopPropagation();
    onCopyChip(value, label);
    setCopiedValue(value);
    window.setTimeout(() => {
      setCopiedValue((prev) => (prev === value ? null : prev));
    }, 1400);
  };

  // Build up to 3 tappable extracted entity chips (Primary Amount, Reference ID, Date)
  const chips: Array<{ value: string; label: string; kind: 'amount' | 'id' | 'date' }> = [];
  if (item.entities.primaryAmount) {
    chips.push({ value: item.entities.primaryAmount, label: 'Amount', kind: 'amount' });
  }
  if (item.entities.referenceIds[0]) {
    chips.push({ value: item.entities.referenceIds[0], label: 'ID', kind: 'id' });
  }
  if (item.entities.dates[0] && chips.length < 3) {
    chips.push({ value: item.entities.dates[0], label: 'Date', kind: 'date' });
  }

  return (
    <article
      onClick={() => onOpen(item)}
      onKeyDown={(e) => {
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault();
          onOpen(item);
        }
      }}
      role="button"
      tabIndex={0}
      aria-label={`Open ${item.category} screenshot ${item.sourceName}`}
      className="group relative flex flex-col rounded-2xl bg-[#131822] border border-white/[0.08] hover:border-sky-400/40 transition-colors duration-150 overflow-hidden cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sky-400"
    >
      {/* Thumbnail Preview */}
      <div className="relative aspect-[4/3] w-full bg-[#0D1119] overflow-hidden">
        {thumbUrl ? (
          <img
            src={thumbUrl}
            alt={item.sourceName}
            loading="lazy"
            referrerPolicy="no-referrer"
            className="w-full h-full object-cover object-top group-hover:scale-[1.02] transition-transform duration-200"
          />
        ) : (
          <div className="w-full h-full bg-[#161E2E]" />
        )}
        <div className="pointer-events-none absolute inset-x-0 bottom-0 h-16 bg-gradient-to-t from-[#131822] via-[#131822]/40 to-transparent" />

        {matchScore !== null && (
          <div className="absolute top-2.5 right-2.5 rounded-lg bg-[#0B0E14]/90 backdrop-blur-md border border-sky-400/35 px-2.5 py-1 text-xs font-mono tabular-nums font-medium text-sky-300">
            {matchScore}% match
          </div>
        )}
      </div>

      {/* Content */}
      <div className="flex flex-col flex-1 p-4 gap-2.5">
        {/* Clean unboxed metadata line */}
        <div className="flex items-center justify-between gap-2 text-xs text-slate-400">
          <div className="flex items-center gap-1.5 min-w-0 truncate">
            <span className="font-medium text-slate-200">{item.category}</span>
            <span aria-hidden="true">·</span>
            <span className="tabular-nums">{formatShortDate(item.createdAt)}</span>
          </div>
          {(isExpiringSoon || isExpired) && (
            <span
              className={`inline-flex items-center gap-1 text-xs font-medium shrink-0 tabular-nums ${
                isExpired ? 'text-rose-400' : 'text-amber-400'
              }`}
            >
              <CalendarClock className="w-3.5 h-3.5" />
              {isExpired ? 'Expired' : daysUntil === 0 ? 'Today' : `${daysUntil}d left`}
            </span>
          )}
        </div>

        {/* Extracted Snippet */}
        <p className="text-sm text-slate-200 leading-snug line-clamp-2 min-h-[2.5rem]">
          {snippet || 'No text detected yet — tap to edit'}
        </p>

        {/* Tappable Entity Chips */}
        {chips.length > 0 && (
          <div className="flex flex-wrap gap-1.5 pt-1 mt-auto">
            {chips.map((chip) => {
              const isCopied = copiedValue === chip.value;
              return (
                <button
                  key={`${chip.kind}-${chip.value}`}
                  type="button"
                  onClick={(e) => handleChipClick(e, chip.value, chip.label)}
                  title={`Copy ${chip.label}: ${chip.value}`}
                  className={`min-h-[32px] px-2.5 py-1 rounded-lg text-xs font-mono tabular-nums inline-flex items-center gap-1.5 border transition-colors ${
                    isCopied
                      ? 'bg-emerald-500/15 border-emerald-400/40 text-emerald-300'
                      : chip.kind === 'amount'
                        ? 'bg-sky-500/10 border-sky-400/25 text-sky-300 hover:bg-sky-500/20'
                        : 'bg-white/[0.04] border-white/10 text-slate-300 hover:bg-white/[0.08]'
                  }`}
                >
                  <span className="truncate max-w-[140px]">{chip.value}</span>
                  {isCopied ? (
                    <Check className="w-3 h-3 shrink-0 text-emerald-300" />
                  ) : (
                    <Copy className="w-3 h-3 shrink-0 opacity-60" />
                  )}
                </button>
              );
            })}
          </div>
        )}
      </div>
    </article>
  );
};
