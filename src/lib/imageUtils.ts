export interface ProcessedImage {
  imageBlob: Blob;
  thumbnailBlob: Blob;
  width: number;
  height: number;
}

async function loadImageSource(blob: Blob): Promise<{
  width: number;
  height: number;
  draw: (ctx: CanvasRenderingContext2D, w: number, h: number) => void;
  cleanup: () => void;
}> {
  if (typeof createImageBitmap === 'function') {
    try {
      const bitmap = await createImageBitmap(blob);
      return {
        width: bitmap.width,
        height: bitmap.height,
        draw: (ctx, w, h) => ctx.drawImage(bitmap, 0, 0, w, h),
        cleanup: () => bitmap.close(),
      };
    } catch {
      // Fallback to HTMLImageElement
    }
  }

  const url = URL.createObjectURL(blob);
  const img = await new Promise<HTMLImageElement>((resolve, reject) => {
    const el = new Image();
    el.onload = () => resolve(el);
    el.onerror = () => reject(new Error('Failed to decode image'));
    el.src = url;
  });

  return {
    width: img.naturalWidth || img.width,
    height: img.naturalHeight || img.height,
    draw: (ctx, w, h) => ctx.drawImage(img, 0, 0, w, h),
    cleanup: () => URL.revokeObjectURL(url),
  };
}

function renderResizedJpeg(
  draw: (ctx: CanvasRenderingContext2D, w: number, h: number) => void,
  srcWidth: number,
  srcHeight: number,
  maxWidth: number,
  quality: number,
): Promise<{ blob: Blob; width: number; height: number }> {
  const scale = srcWidth > maxWidth ? maxWidth / srcWidth : 1;
  const targetWidth = Math.max(1, Math.round(srcWidth * scale));
  const targetHeight = Math.max(1, Math.round(srcHeight * scale));

  const canvas = document.createElement('canvas');
  canvas.width = targetWidth;
  canvas.height = targetHeight;

  const ctx = canvas.getContext('2d');
  if (!ctx) {
    return Promise.reject(new Error('Canvas 2D context unavailable'));
  }

  // Fill white backing for transparent PNG screenshots before JPEG compression
  ctx.fillStyle = '#0F172A';
  ctx.fillRect(0, 0, targetWidth, targetHeight);
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = 'high';
  draw(ctx, targetWidth, targetHeight);

  return new Promise((resolve, reject) => {
    canvas.toBlob(
      (blob) => {
        if (!blob) {
          reject(new Error('Failed to encode compressed JPEG'));
          return;
        }
        resolve({ blob, width: targetWidth, height: targetHeight });
      },
      'image/jpeg',
      quality,
    );
  });
}

export async function processImageFile(file: Blob): Promise<ProcessedImage> {
  const source = await loadImageSource(file);
  try {
    const [full, thumb] = await Promise.all([
      renderResizedJpeg(source.draw, source.width, source.height, 1280, 0.82),
      renderResizedJpeg(source.draw, source.width, source.height, 320, 0.78),
    ]);

    return {
      imageBlob: full.blob,
      thumbnailBlob: thumb.blob,
      width: full.width,
      height: full.height,
    };
  } finally {
    source.cleanup();
  }
}

export function blobToDataUrl(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onloadend = () => {
      if (typeof reader.result === 'string') {
        resolve(reader.result);
      } else {
        reject(new Error('Failed to convert Blob to Data URL'));
      }
    };
    reader.onerror = () => reject(reader.error ?? new Error('FileReader error'));
    reader.readAsDataURL(blob);
  });
}

export async function dataUrlToBlob(dataUrl: string): Promise<Blob> {
  const response = await fetch(dataUrl);
  return response.blob();
}

export function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}
