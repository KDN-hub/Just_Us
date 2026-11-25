// ============================================================
//  Just Us — in-memory upload progress (not persisted)
//
//  Progress is a per-frame signal, so it deliberately lives in a
//  tiny external store instead of IndexedDB. The durable queue
//  in Dexie only records attempts/errors.
// ============================================================

export type UploadState = "queued" | "uploading" | "failed";

export interface UploadProgress {
  id: string;
  name: string;
  state: UploadState;
  /** 0–100, or null when the transport cannot report bytes. */
  percent: number | null;
  error?: string | null;
}

const EMPTY: UploadProgress[] = [];
const uploads = new Map<string, UploadProgress>();
const listeners = new Set<() => void>();
let snapshot: UploadProgress[] = EMPTY;

function rebuildSnapshot(): void {
  snapshot = Array.from(uploads.values());
  listeners.forEach((listener) => listener());
}

export function reportUpload(progress: UploadProgress): void {
  uploads.set(progress.id, progress);
  rebuildSnapshot();
}

export function updateUploadProgress(id: string, loaded: number, total: number): void {
  const current = uploads.get(id);
  if (!current) return;
  const percent = total > 0 ? Math.min(100, Math.round((loaded / total) * 100)) : null;
  uploads.set(id, { ...current, state: "uploading", percent });
  rebuildSnapshot();
}

export function clearUpload(id: string): void {
  if (!uploads.delete(id)) return;
  rebuildSnapshot();
}

export function clearAllUploads(): void {
  if (uploads.size === 0) return;
  uploads.clear();
  rebuildSnapshot();
}

export function subscribeUploads(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function getUploadSnapshot(): UploadProgress[] {
  return snapshot;
}

export function getEmptyUploadSnapshot(): UploadProgress[] {
  return EMPTY;
}
