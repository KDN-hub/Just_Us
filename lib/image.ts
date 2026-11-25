// ============================================================
//  Just Us — image preparation for upload (pure math + canvas)
//
//  Phone cameras produce 3–12 MB JPEG/HEIC images. Sending those
//  on a 2G link is slow for the sender and expensive for the
//  receiver. We resize/encode once, locally, before the bytes
//  ever reach Storage. Animated GIFs and SVGs are left alone.
// ============================================================

export interface ImageBudget {
  maxDimension: number;
  quality: number;
}

export interface PreparedImage {
  blob: Blob;
  mimeType: string;
  extension: string;
}

/** Pure helper (unit-tested): fit inside a square without upscaling. */
export function fitWithin(width: number, height: number, maxDimension: number): { width: number; height: number } {
  const safeMax = Math.max(1, Math.floor(maxDimension));
  const w = Math.max(1, Math.round(width));
  const h = Math.max(1, Math.round(height));
  const scale = Math.min(1, safeMax / Math.max(w, h));
  return { width: Math.max(1, Math.round(w * scale)), height: Math.max(1, Math.round(h * scale)) };
}

/**
 * Pure helper (unit-tested): choose a dimension/quality budget from the
 * browser's data-saving hint and effective connection type.
 */
export function imageBudget(saveData: boolean, effectiveType?: string | null): ImageBudget {
  const type = (effectiveType ?? "").toLowerCase();
  if (saveData || type === "slow-2g" || type === "2g") {
    return { maxDimension: 1280, quality: 0.7 };
  }
  if (type === "3g") return { maxDimension: 1600, quality: 0.78 };
  return { maxDimension: 2048, quality: 0.82 };
}

interface NetworkInformationLike {
  saveData?: boolean;
  effectiveType?: string;
}

export function currentImageBudget(): ImageBudget {
  if (typeof navigator === "undefined") return imageBudget(false);
  const connection = (navigator as Navigator & { connection?: NetworkInformationLike }).connection;
  return imageBudget(Boolean(connection?.saveData), connection?.effectiveType);
}

function extensionFor(mime: string): string {
  if (mime === "image/webp") return "webp";
  if (mime === "image/png") return "png";
  if (mime === "image/gif") return "gif";
  if (mime === "image/svg+xml") return "svg";
  if (mime === "image/avif") return "avif";
  if (mime === "image/heic" || mime === "image/heif") return "heic";
  if (mime === "image/bmp") return "bmp";
  if (mime === "image/tiff") return "tiff";
  return "jpg";
}

function isProcessableImage(file: File | Blob): boolean {
  const type = (file.type || "").toLowerCase();
  return type.startsWith("image/") && type !== "image/gif" && type !== "image/svg+xml";
}

async function loadBitmap(file: File | Blob): Promise<{ source: CanvasImageSource; width: number; height: number; close?: () => void }> {
  if (typeof createImageBitmap === "function") {
    try {
      const bitmap = await createImageBitmap(file, { imageOrientation: "from-image" } as ImageBitmapOptions);
      return { source: bitmap, width: bitmap.width, height: bitmap.height, close: () => bitmap.close() };
    } catch {
      // Safari/older engines: fall through to an <img>.
    }
  }

  const url = URL.createObjectURL(file);
  try {
    const image = await new Promise<HTMLImageElement>((resolve, reject) => {
      const img = new Image();
      img.onload = () => resolve(img);
      img.onerror = () => reject(new Error("image decode failed"));
      img.src = url;
    });
    // Safari can still need the object URL while the image is being drawn.
    return {
      source: image,
      width: image.naturalWidth,
      height: image.naturalHeight,
      close: () => URL.revokeObjectURL(url),
    };
  } catch (error) {
    URL.revokeObjectURL(url);
    throw error;
  }
}

function canvasToBlob(canvas: HTMLCanvasElement, type: string, quality: number): Promise<Blob> {
  return new Promise((resolve, reject) => {
    canvas.toBlob((blob) => (blob ? resolve(blob) : reject(new Error("canvas encode failed"))), type, quality);
  });
}

let supportsWebp: boolean | null = null;
function canEncodeWebp(): boolean {
  if (supportsWebp !== null) return supportsWebp;
  try {
    const probe = document.createElement("canvas");
    probe.width = 1;
    probe.height = 1;
    supportsWebp = probe.toDataURL("image/webp").startsWith("data:image/webp");
  } catch {
    supportsWebp = false;
  }
  return supportsWebp;
}

/**
 * Downscale + re-encode one image. Returns the original blob when compression
 * would make it larger or when the browser cannot decode the format.
 */
export async function prepareImageForUpload(
  file: File | Blob,
  budget: ImageBudget = currentImageBudget(),
): Promise<PreparedImage> {
  const originalType = file.type || "application/octet-stream";
  const original: PreparedImage = {
    blob: file,
    mimeType: originalType,
    extension: extensionFor(originalType),
  };

  if (!isProcessableImage(file) || typeof document === "undefined") return original;

  let decoded: Awaited<ReturnType<typeof loadBitmap>> | null = null;
  try {
    decoded = await loadBitmap(file);
    const target = fitWithin(decoded.width, decoded.height, budget.maxDimension);
    const scaled = target.width !== decoded.width || target.height !== decoded.height;

    // A small image that already fits does not benefit from another lossy pass.
    if (!scaled && file.size < 300_000) return original;

    const canvas = document.createElement("canvas");
    canvas.width = target.width;
    canvas.height = target.height;
    const context = canvas.getContext("2d");
    if (!context) return original;

    // WebP keeps alpha. Only the old no-WebP/JPEG fallback needs a white
    // background, otherwise transparent PNG screenshots turn black.
    if (!canEncodeWebp()) {
      context.fillStyle = "#ffffff";
      context.fillRect(0, 0, target.width, target.height);
    }
    context.imageSmoothingEnabled = true;
    context.imageSmoothingQuality = "high";
    context.drawImage(decoded.source, 0, 0, target.width, target.height);

    let encoded = await canvasToBlob(canvas, "image/webp", budget.quality);
    if (encoded.type !== "image/webp") {
      encoded = await canvasToBlob(canvas, "image/jpeg", budget.quality);
    }

    if (!scaled && encoded.size >= file.size) return original;

    return {
      blob: encoded,
      mimeType: encoded.type || "image/jpeg",
      extension: extensionFor(encoded.type || "image/jpeg"),
    };
  } catch (error) {
    console.warn("[media] image compression skipped:", error);
    return original;
  } finally {
    decoded?.close?.();
  }
}
