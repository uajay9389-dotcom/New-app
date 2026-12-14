import type { ModelStatus, VaultCategory } from '../types/vault';

type StatusListener = (status: ModelStatus) => void;

interface PendingRequest {
  resolve: (value: any) => void;
  reject: (err: Error) => void;
  onStage?: (stage: 'ocr' | 'embedding') => void;
}

class OfflineAIClient {
  private worker: Worker | null = null;
  private pending = new Map<string, PendingRequest>();
  private listeners = new Set<StatusListener>();
  private status: ModelStatus = {
    phase: 'idle',
    progress: 0,
    message: 'Starting AI Engine...',
    backend: null,
    ocrReady: false,
  };

  private ensureWorker(): Worker {
    if (this.worker) return this.worker;

    const worker = new Worker(new URL('../workers/ai.worker.ts', import.meta.url), {
      type: 'module',
    });

    worker.onmessage = (event: MessageEvent<any>) => {
      const msg = event.data;
      if (msg.type === 'MODEL_STATUS') {
        this.status = {
          phase: msg.phase,
          progress: msg.progress,
          message: msg.message,
          backend: msg.backend,
          ocrReady: msg.ocrReady,
        };
        for (const listener of this.listeners) {
          listener(this.status);
        }
        return;
      }

      if (msg.type === 'IMAGE_STAGE') {
        const req = this.pending.get(msg.requestId);
        req?.onStage?.(msg.stage);
        return;
      }

      if (msg.type === 'PROCESS_IMAGE_RESULT' || msg.type === 'EMBED_TEXT_RESULT' || msg.type === 'EMBED_QUERY_RESULT') {
        const req = this.pending.get(msg.requestId);
        if (req) {
          this.pending.delete(msg.requestId);
          req.resolve(msg);
        }
        return;
      }

      if (msg.type === 'ERROR' && msg.requestId) {
        const req = this.pending.get(msg.requestId);
        if (req) {
          this.pending.delete(msg.requestId);
          req.reject(new Error(msg.message || 'Worker inference error'));
        }
      }
    };

    worker.onerror = (err) => {
      console.error('AI worker error:', err);
      this.status = {
        ...this.status,
        phase: 'error',
        message: 'Worker error — keyword fallback active',
      };
      for (const listener of this.listeners) {
        listener(this.status);
      }
    };

    this.worker = worker;
    return worker;
  }

  init() {
    const worker = this.ensureWorker();
    worker.postMessage({ type: 'INIT' });
  }

  getStatus(): ModelStatus {
    return this.status;
  }

  subscribe(listener: StatusListener): () => void {
    this.listeners.add(listener);
    listener(this.status);
    return () => {
      this.listeners.delete(listener);
    };
  }

  processImage(
    imageBlob: Blob,
    onStage?: (stage: 'ocr' | 'embedding') => void,
  ): Promise<{ ocrText: string; embedding: Float32Array | null; category: VaultCategory }> {
    const worker = this.ensureWorker();
    const requestId = crypto.randomUUID();
    return new Promise((resolve, reject) => {
      this.pending.set(requestId, { resolve, reject, onStage });
      worker.postMessage({ type: 'PROCESS_IMAGE', requestId, imageBlob });
    });
  }

  embedText(text: string): Promise<{ embedding: Float32Array | null; category: VaultCategory }> {
    const worker = this.ensureWorker();
    const requestId = crypto.randomUUID();
    return new Promise((resolve, reject) => {
      this.pending.set(requestId, { resolve, reject });
      worker.postMessage({ type: 'EMBED_TEXT', requestId, text });
    });
  }

  embedQuery(query: string): Promise<Float32Array | null> {
    const worker = this.ensureWorker();
    const requestId = crypto.randomUUID();
    return new Promise((resolve, reject) => {
      this.pending.set(requestId, {
        resolve: (res) => resolve(res.embedding ?? null),
        reject,
      });
      worker.postMessage({ type: 'EMBED_QUERY', requestId, query });
    });
  }
}

export const aiClient = new OfflineAIClient();
