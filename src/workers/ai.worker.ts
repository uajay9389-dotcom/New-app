import { env, pipeline, type FeatureExtractionPipeline } from '@huggingface/transformers';
import { createWorker, type Worker as TesseractWorker } from 'tesseract.js';
import { classifyByKeywords, cosineSimilarity } from '../lib/extractors';
import type { ModelPhase, VaultCategory } from '../types/vault';

// Configure ONNX Runtime WASM safely for mobile browsers without COOP/COEP headers
env.allowLocalModels = false;
if (env.backends?.onnx?.wasm) {
  env.backends.onnx.wasm.numThreads = 1;
}

const CATEGORY_ANCHORS: Record<VaultCategory, string> = {
  Receipts:
    'store purchase receipt restaurant coffee shop subtotal sales tax tip grand total paid cash credit card invoice merchant order',
  Tickets:
    'boarding pass flight train bus concert event ticket PNR seat number gate terminal departure arrival platform passenger booking confirmation',
  Notes:
    'handwritten study note lecture summary class notes todo list checklist meeting notes brainstorm reminder exam deadline',
  Warranty:
    'product warranty certificate serial number model number manufacturer guarantee coverage valid until expiration protection plan',
  Other:
    'phone settings screen system preferences storage wifi configuration dashboard profile notification screenshot',
};

type WorkerRequest =
  | { type: 'INIT' }
  | { type: 'PROCESS_IMAGE'; requestId: string; imageBlob: Blob }
  | { type: 'EMBED_TEXT'; requestId: string; text: string }
  | { type: 'EMBED_QUERY'; requestId: string; query: string };

type WorkerResponse =
  | {
      type: 'MODEL_STATUS';
      phase: ModelPhase;
      progress: number;
      message: string;
      backend: 'webgpu' | 'wasm' | null;
      ocrReady: boolean;
    }
  | {
      type: 'IMAGE_STAGE';
      requestId: string;
      stage: 'ocr' | 'embedding';
    }
  | {
      type: 'PROCESS_IMAGE_RESULT';
      requestId: string;
      ocrText: string;
      embedding: Float32Array | null;
      category: VaultCategory;
    }
  | {
      type: 'EMBED_TEXT_RESULT';
      requestId: string;
      embedding: Float32Array | null;
      category: VaultCategory;
    }
  | {
      type: 'EMBED_QUERY_RESULT';
      requestId: string;
      embedding: Float32Array | null;
    }
  | {
      type: 'ERROR';
      requestId?: string;
      message: string;
    };

let extractor: FeatureExtractionPipeline | null = null;
let extractorPromise: Promise<FeatureExtractionPipeline | null> | null = null;
let ocrWorker: TesseractWorker | null = null;
let ocrWorkerPromise: Promise<TesseractWorker> | null = null;
let anchorEmbeddings: Record<VaultCategory, Float32Array> | null = null;
let activeBackend: 'webgpu' | 'wasm' | null = null;
let isOcrReady = false;
let currentPhase: ModelPhase = 'idle';
let currentProgress = 0;

function postStatus(phase: ModelPhase, progress: number, message: string) {
  currentPhase = phase;
  currentProgress = progress;
  const payload: WorkerResponse = {
    type: 'MODEL_STATUS',
    phase,
    progress,
    message,
    backend: activeBackend,
    ocrReady: isOcrReady,
  };
  self.postMessage(payload);
}

function l2Normalize(vec: Float32Array): Float32Array {
  let sumSq = 0;
  for (let i = 0; i < vec.length; i++) {
    sumSq += vec[i] * vec[i];
  }
  const norm = Math.sqrt(sumSq);
  if (norm === 0) return vec;
  const out = new Float32Array(vec.length);
  for (let i = 0; i < vec.length; i++) {
    out[i] = vec[i] / norm;
  }
  return out;
}

async function computeEmbedding(text: string): Promise<Float32Array | null> {
  if (!extractor || !text.trim()) return null;
  const cleaned = text.replace(/\s+/g, ' ').trim().slice(0, 1500);
  const output = await extractor(cleaned, { pooling: 'mean', normalize: true });
  const raw = output.data as Float32Array | number[];
  return l2Normalize(new Float32Array(raw));
}

async function ensureAnchors(): Promise<void> {
  if (anchorEmbeddings || !extractor) return;
  const entries = await Promise.all(
    (Object.keys(CATEGORY_ANCHORS) as VaultCategory[]).map(async (cat) => {
      const vec = await computeEmbedding(CATEGORY_ANCHORS[cat]);
      return [cat, vec ?? new Float32Array(384)] as const;
    }),
  );
  anchorEmbeddings = Object.fromEntries(entries) as Record<VaultCategory, Float32Array>;
}

function classifyWithEmbeddings(embedding: Float32Array | null, text: string): VaultCategory {
  const keywordCat = classifyByKeywords(text);
  if (!embedding || !anchorEmbeddings) {
    return keywordCat;
  }

  let bestCat: VaultCategory = 'Other';
  let bestScore = -Infinity;
  for (const cat of Object.keys(anchorEmbeddings) as VaultCategory[]) {
    let score = cosineSimilarity(embedding, anchorEmbeddings[cat]);
    // Gentle prior boost if deterministic keyword rules strongly match a non-Other category
    if (cat === keywordCat && keywordCat !== 'Other') {
      score += 0.08;
    }
    if (score > bestScore) {
      bestScore = score;
      bestCat = cat;
    }
  }
  return bestCat;
}

async function detectPreferredDevice(): Promise<'webgpu' | 'wasm'> {
  try {
    const nav = self.navigator as unknown as {
      gpu?: { requestAdapter?: () => Promise<unknown> };
    };
    if (nav?.gpu?.requestAdapter) {
      const adapter = await nav.gpu.requestAdapter();
      if (adapter) return 'webgpu';
    }
  } catch {
    // Fallback to wasm
  }
  return 'wasm';
}

async function initEmbeddingModel(): Promise<FeatureExtractionPipeline | null> {
  if (extractor) return extractor;
  if (extractorPromise) return extractorPromise;

  extractorPromise = (async () => {
    const fileProgress = new Map<string, { loaded: number; total: number }>();

    const onProgress = (event: {
      status?: string;
      file?: string;
      progress?: number;
      loaded?: number;
      total?: number;
    }) => {
      if (event.status === 'progress' || event.status === 'download') {
        const key = event.file || 'model';
        if (typeof event.loaded === 'number' && typeof event.total === 'number' && event.total > 0) {
          fileProgress.set(key, { loaded: event.loaded, total: event.total });
          let sumLoaded = 0;
          let sumTotal = 0;
          for (const entry of fileProgress.values()) {
            sumLoaded += entry.loaded;
            sumTotal += entry.total;
          }
          const pct = Math.min(99, Math.max(1, Math.round((sumLoaded / sumTotal) * 100)));
          postStatus('downloading', pct, `Downloading AI Engine... ${pct}%`);
        } else if (typeof event.progress === 'number') {
          const pct = Math.min(99, Math.max(1, Math.round(event.progress)));
          postStatus('downloading', pct, `Downloading AI Engine... ${pct}%`);
        }
      } else if (event.status === 'ready') {
        postStatus('initializing', 99, 'Preparing semantic index...');
      }
    };

    try {
      postStatus('downloading', 1, 'Downloading AI Engine... 1%');
      const preferred = await detectPreferredDevice();

      try {
        activeBackend = preferred;
        extractor = await pipeline('feature-extraction', 'Xenova/all-MiniLM-L6-v2', {
          dtype: 'q8',
          device: preferred,
          progress_callback: onProgress,
        });
      } catch (err) {
        if (preferred === 'webgpu') {
          activeBackend = 'wasm';
          extractor = await pipeline('feature-extraction', 'Xenova/all-MiniLM-L6-v2', {
            dtype: 'q8',
            device: 'wasm',
            progress_callback: onProgress,
          });
        } else {
          throw err;
        }
      }

      await ensureAnchors();
      postStatus('ready', 100, 'Offline AI Ready');
      return extractor;
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Failed to load embedding model';
      postStatus('error', 0, `Keyword fallback (${msg.slice(0, 40)})`);
      return null;
    }
  })();

  return extractorPromise;
}

async function getOcrWorker(): Promise<TesseractWorker> {
  if (ocrWorker) return ocrWorker;
  if (ocrWorkerPromise) return ocrWorkerPromise;

  ocrWorkerPromise = (async () => {
    const worker = await createWorker('eng', 1);
    ocrWorker = worker;
    isOcrReady = true;
    postStatus(currentPhase, currentProgress, currentPhase === 'ready' ? 'Offline AI Ready' : 'OCR engine ready');
    return worker;
  })();

  return ocrWorkerPromise;
}

// Serialize OCR recognition calls to prevent concurrent Tesseract worker state collisions
let ocrQueue: Promise<unknown> = Promise.resolve();

function enqueueOcr<T>(task: () => Promise<T>): Promise<T> {
  const next = ocrQueue.then(task, task);
  ocrQueue = next.catch(() => undefined);
  return next;
}

self.addEventListener('message', async (event: MessageEvent<WorkerRequest>) => {
  const data = event.data;

  if (data.type === 'INIT') {
    // Start embedding model download + warm up OCR engine concurrently
    void initEmbeddingModel();
    void getOcrWorker().catch(() => undefined);
    return;
  }

  if (data.type === 'PROCESS_IMAGE') {
    const { requestId, imageBlob } = data;
    try {
      self.postMessage({ type: 'IMAGE_STAGE', requestId, stage: 'ocr' } satisfies WorkerResponse);

      let ocrText = '';
      try {
        ocrText = await enqueueOcr(async () => {
          const worker = await getOcrWorker();
          const result = await worker.recognize(imageBlob);
          return (result.data.text || '').trim();
        });
      } catch (ocrErr) {
        console.warn('OCR failed, continuing with empty OCR text:', ocrErr);
        ocrText = '';
      }

      self.postMessage({ type: 'IMAGE_STAGE', requestId, stage: 'embedding' } satisfies WorkerResponse);

      let embedding: Float32Array | null = null;
      if (extractor && ocrText.trim()) {
        try {
          embedding = await computeEmbedding(ocrText);
        } catch {
          embedding = null;
        }
      }

      const category = classifyWithEmbeddings(embedding, ocrText);

      const response: WorkerResponse = {
        type: 'PROCESS_IMAGE_RESULT',
        requestId,
        ocrText,
        embedding,
        category,
      };
      self.postMessage(response);
    } catch (err) {
      self.postMessage({
        type: 'ERROR',
        requestId,
        message: err instanceof Error ? err.message : 'Image processing failed',
      } satisfies WorkerResponse);
    }
    return;
  }

  if (data.type === 'EMBED_TEXT') {
    const { requestId, text } = data;
    try {
      const embedding = extractor && text.trim() ? await computeEmbedding(text) : null;
      const category = classifyWithEmbeddings(embedding, text);
      self.postMessage({
        type: 'EMBED_TEXT_RESULT',
        requestId,
        embedding,
        category,
      } satisfies WorkerResponse);
    } catch (err) {
      self.postMessage({
        type: 'ERROR',
        requestId,
        message: err instanceof Error ? err.message : 'Embedding text failed',
      } satisfies WorkerResponse);
    }
    return;
  }

  if (data.type === 'EMBED_QUERY') {
    const { requestId, query } = data;
    try {
      const embedding = extractor && query.trim() ? await computeEmbedding(query) : null;
      self.postMessage({
        type: 'EMBED_QUERY_RESULT',
        requestId,
        embedding,
      } satisfies WorkerResponse);
    } catch (err) {
      self.postMessage({
        type: 'ERROR',
        requestId,
        message: err instanceof Error ? err.message : 'Query embedding failed',
      } satisfies WorkerResponse);
    }
  }
});
