import type { ExtractedEntities, SearchResult, SortOption, VaultCategory, VaultItem } from '../types/vault';

const AMOUNT_REGEX =
  /(?:(?:₹|\$|€|Rs\.?|INR|USD|EUR)\s*\d{1,3}(?:,\d{3})*(?:\.\d{1,2})?|\d{1,3}(?:,\d{3})*(?:\.\d{1,2})?\s*(?:INR|USD|EUR))/gi;

const DATE_REGEX =
  /\b(?:\d{4}[-/]\d{1,2}[-/]\d{1,2}|\d{1,2}[-/]\d{1,2}[-/]\d{2,4}|(?:Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)[a-z]*\s+\d{1,2},?\s+\d{2,4}|\d{1,2}\s+(?:Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)[a-z]*\s+\d{2,4})\b/gi;

const LABELED_ID_REGEX =
  /\b(?:PNR|Order(?:\s*ID|\s*#)?|Ref(?:erence)?(?:\s*ID|\s*#)?|Invoice(?:\s*No|\s*#)?|INV|Booking(?:\s*ID|\s*Ref)?|Ticket(?:\s*No|\s*#)?|TXN|Serial(?:\s*No|\s*#)?|S\/N|Policy(?:\s*No)?)\s*[:#-]?\s*([A-Z0-9][A-Z0-9-]{3,20})\b/gi;

const CODE_TOKEN_REGEX =
  /\b(?:(?:ORD|INV|PNR|TXN|REF|SN|BKG|TKT)-[A-Z0-9-]{3,16}|[A-Z]{2,4}\d{4,10}[A-Z0-9]*)\b/g;

function parseNumericAmount(raw: string): number | null {
  const cleaned = raw.replace(/[^\d.]/g, '');
  if (!cleaned) return null;
  const val = Number.parseFloat(cleaned);
  return Number.isFinite(val) ? val : null;
}

export function extractEntities(text: string): ExtractedEntities {
  if (!text || !text.trim()) {
    return {
      amounts: [],
      dates: [],
      referenceIds: [],
      primaryAmount: null,
      primaryAmountValue: null,
    };
  }

  const amountSet = new Set<string>();
  const amountMatches = text.match(AMOUNT_REGEX) ?? [];
  for (const m of amountMatches) {
    const normalized = m.replace(/\s+/g, ' ').trim();
    const numeric = parseNumericAmount(normalized);
    if (numeric !== null && numeric > 0 && numeric < 10_000_000) {
      amountSet.add(normalized);
    }
  }
  const amounts = Array.from(amountSet).slice(0, 6);

  // Pick primary amount: prioritize lines with total/paid/fare/amount due/grand total
  let primaryAmount: string | null = null;
  let primaryAmountValue: number | null = null;
  const lines = text.split(/\r?\n/);

  for (const line of lines) {
    if (/(?:grand\s*total|total\s*due|total|amount\s*paid|paid|fare|balance|price)/i.test(line)) {
      const lineAmounts = line.match(AMOUNT_REGEX);
      if (lineAmounts && lineAmounts.length > 0) {
        const candidate = lineAmounts[lineAmounts.length - 1].replace(/\s+/g, ' ').trim();
        const val = parseNumericAmount(candidate);
        if (val !== null && val > 0) {
          primaryAmount = candidate;
          primaryAmountValue = val;
          break;
        }
      }
    }
  }

  if (primaryAmount === null && amounts.length > 0) {
    let maxVal = -1;
    for (const amt of amounts) {
      const val = parseNumericAmount(amt);
      if (val !== null && val > maxVal) {
        maxVal = val;
        primaryAmount = amt;
        primaryAmountValue = val;
      }
    }
  }

  const dateSet = new Set<string>();
  const dateMatches = text.match(DATE_REGEX) ?? [];
  for (const d of dateMatches) {
    dateSet.add(d.replace(/\s+/g, ' ').trim());
  }
  const dates = Array.from(dateSet).slice(0, 4);

  const idSet = new Set<string>();
  let match: RegExpExecArray | null;
  const labeledRegex = new RegExp(LABELED_ID_REGEX.source, 'gi');
  while ((match = labeledRegex.exec(text)) !== null) {
    const code = match[1]?.trim();
    if (code && /\d/.test(code) && code.length >= 4) {
      idSet.add(code.toUpperCase());
    }
  }

  const codeMatches = text.match(CODE_TOKEN_REGEX) ?? [];
  for (const c of codeMatches) {
    if (/\d/.test(c) && c.length >= 5) {
      idSet.add(c.toUpperCase());
    }
  }

  const referenceIds = Array.from(idSet).slice(0, 5);

  return {
    amounts,
    dates,
    referenceIds,
    primaryAmount,
    primaryAmountValue,
  };
}

export function classifyByKeywords(text: string): VaultCategory {
  const lower = text.toLowerCase();

  const scores: Record<VaultCategory, number> = {
    Receipts: 0,
    Tickets: 0,
    Notes: 0,
    Warranty: 0,
    Other: 0.5,
  };

  const receiptHits = ['receipt', 'subtotal', 'tax', 'gst', 'vat', 'total', 'paid', 'invoice', 'cashier', 'cafe', 'bistro', 'coffee', 'order #', 'tip'];
  const ticketHits = ['pnr', 'boarding', 'flight', 'train', 'seat', 'coach', 'gate', 'departure', 'arrival', 'platform', 'ticket', 'passenger', 'admit one', 'venue', 'rail'];
  const noteHits = ['note', 'lecture', 'study', 'todo', 'to-do', 'meeting', 'summary', 'theorem', 'chapter', 'remember', 'exam', 'agenda', 'checklist', 'ideas'];
  const warrantyHits = ['warranty', 'serial', 'guarantee', 'coverage', 'expires', 'valid until', 'manufacturer', 'protection plan', 'model no', 'certificate', 's/n'];

  for (const k of receiptHits) if (lower.includes(k)) scores.Receipts += 1.2;
  for (const k of ticketHits) if (lower.includes(k)) scores.Tickets += 1.3;
  for (const k of noteHits) if (lower.includes(k)) scores.Notes += 1.2;
  for (const k of warrantyHits) if (lower.includes(k)) scores.Warranty += 1.4;

  let best: VaultCategory = 'Other';
  let bestScore = scores.Other;
  for (const cat of ['Receipts', 'Tickets', 'Notes', 'Warranty'] as VaultCategory[]) {
    if (scores[cat] > bestScore) {
      bestScore = scores[cat];
      best = cat;
    }
  }
  return best;
}

export function cosineSimilarity(a: Float32Array | number[], b: Float32Array | number[]): number {
  const len = Math.min(a.length, b.length);
  if (len === 0) return 0;
  let dot = 0;
  let normA = 0;
  let normB = 0;
  for (let i = 0; i < len; i++) {
    const va = a[i];
    const vb = b[i];
    dot += va * vb;
    normA += va * va;
    normB += vb * vb;
  }
  const denom = Math.sqrt(normA) * Math.sqrt(normB);
  if (denom === 0) return 0;
  return dot / denom;
}

export function computeKeywordScore(query: string, item: VaultItem): number {
  const q = query.trim().toLowerCase();
  if (!q) return 0;

  const haystack = [
    item.ocrText,
    item.userNote,
    item.category,
    item.sourceName,
    ...item.entities.amounts,
    ...item.entities.dates,
    ...item.entities.referenceIds,
  ]
    .join(' ')
    .toLowerCase();

  if (!haystack.trim()) return 0;

  if (haystack.includes(q)) {
    return 1;
  }

  const tokens = q.split(/\s+/).filter((t) => t.length >= 2);
  if (tokens.length === 0) {
    return haystack.includes(q) ? 1 : 0;
  }

  let matchedWeight = 0;
  for (const token of tokens) {
    if (haystack.includes(token)) {
      matchedWeight += 1;
    } else if (token.length >= 4) {
      // Partial prefix/stem match
      const stem = token.slice(0, Math.max(3, token.length - 2));
      if (haystack.includes(stem)) {
        matchedWeight += 0.55;
      }
    }
  }

  return Math.min(1, matchedWeight / tokens.length);
}

export function rankVaultItems(
  items: VaultItem[],
  query: string,
  queryEmbedding: Float32Array | null,
  categoryFilter: VaultCategory | 'All',
  sortBy: SortOption,
): SearchResult[] {
  const filtered =
    categoryFilter === 'All'
      ? items
      : items.filter((item) => item.category === categoryFilter);

  const trimmedQuery = query.trim();

  if (!trimmedQuery) {
    const sorted = [...filtered].sort((a, b) => {
      if (sortBy === 'amount_desc') {
        const av = a.entities.primaryAmountValue ?? -1;
        const bv = b.entities.primaryAmountValue ?? -1;
        if (bv !== av) return bv - av;
      }
      return b.createdAt - a.createdAt;
    });
    return sorted.map((item) => ({ item, matchScore: null }));
  }

  const scored: Array<{ item: VaultItem; rawScore: number; keywordScore: number }> = filtered.map((item) => {
    const keywordScore = computeKeywordScore(trimmedQuery, item);
    if (queryEmbedding && item.embedding) {
      // MiniLM cosine similarity typically sits in ~0.05..0.80 for query-document pairs;
      // normalize smoothly into [0, 1] while preserving ordering.
      const cos = Math.max(0, cosineSimilarity(queryEmbedding, item.embedding));
      const scaledCos = Math.min(1, cos / 0.72);
      const hybrid = 0.75 * scaledCos + 0.25 * keywordScore;
      return { item, rawScore: hybrid, keywordScore };
    }
    return { item, rawScore: keywordScore, keywordScore };
  });

  // When using pure keyword fallback (before embedding model finishes downloading),
  // filter out zero-match items so results stay meaningful.
  const hasAnyEmbeddings = Boolean(queryEmbedding && items.some((i) => i.embedding));
  const relevant = hasAnyEmbeddings
    ? scored.filter((s) => s.rawScore >= 0.18 || s.keywordScore > 0)
    : scored.filter((s) => s.keywordScore > 0);

  relevant.sort((a, b) => {
    if (sortBy === 'newest') return b.item.createdAt - a.item.createdAt;
    if (sortBy === 'amount_desc') {
      const av = a.item.entities.primaryAmountValue ?? -1;
      const bv = b.item.entities.primaryAmountValue ?? -1;
      if (bv !== av) return bv - av;
    }
    return b.rawScore - a.rawScore;
  });

  return relevant.map((s) => ({
    item: s.item,
    matchScore: Math.max(12, Math.min(99, Math.round(s.rawScore * 100))),
  }));
}
