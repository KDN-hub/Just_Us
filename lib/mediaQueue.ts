// ============================================================
//  Just Us — durable media upload queue
//
//  The old flow uploaded first and saved the message second, so a
//  dead tunnel meant the caption/attachment vanished. Now:
//
//    file → compressed (images) → blob + optimistic bubble in Dexie
//         → background upload (same object name on every retry)
//         → swap marker for the public URL → normal message outbox
//
//  Closing the app, refreshing, or losing the network never loses
//  the attachment; the queue resumes on the next open.
// ============================================================

import { supabase } from "@/lib/supabase";
import {
  finishPendingUpload,
  getPendingUpload,
  listPendingUploads,
  markMessageFailed,
  markMessageUploading,
  removePendingUpload,
  savePendingUpload,
  updatePendingUpload,
  type PendingUpload,
} from "@/lib/db";
import {
  classifySendError,
  computeBackoff,
} from "@/lib/messageStatus";
import { drainOutbox } from "@/lib/sync";
import { prepareImageForUpload } from "@/lib/image";
import {
  clearUpload,
  reportUpload,
  updateUploadProgress,
} from "@/lib/uploadProgress";
import { noteBackendReachable, noteBackendUnreachable } from "@/lib/connectivity";

const BUCKET = "chat_media";
const UPLOAD_TIMEOUT_MS = 120_000;
const MAX_BACKOFF_MS = 120_000;

// Literal env access: Next.js inlines NEXT_PUBLIC_* at build time.
const SUPABASE_URL = process.env.NEXT_PUBLIC_SUPABASE_URL;
const SUPABASE_ANON_KEY = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;

export interface QueueMediaInput {
  file: File | Blob;
  /** image | video | audio | file */
  type: string;
  caption?: string;
  conversationId: string;
  senderId: string;
}

class UploadError extends Error {
  status?: number;
  code?: string;
  constructor(message: string, status?: number, code?: string) {
    super(message);
    this.name = "UploadError";
    this.status = status;
    this.code = code;
  }
}

function newId(): string {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    return crypto.randomUUID();
  }
  return "xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx".replace(/[xy]/g, (char) => {
    const random = (Math.random() * 16) | 0;
    const value = char === "x" ? random : (random & 0x3) | 0x8;
    return value.toString(16);
  });
}

function extensionOf(file: File | Blob): string {
  const name = (file as File).name ?? "";
  if (name.includes(".")) {
    const ext = name.split(".").pop()?.toLowerCase();
    if (ext) return ext;
  }
  const type = (file.type || "").toLowerCase();
  if (type.includes("jpeg") || type.includes("jpg")) return "jpg";
  if (type.includes("png")) return "png";
  if (type.includes("webp")) return "webp";
  if (type.includes("gif")) return "gif";
  if (type.includes("mp4")) return "mp4";
  if (type.includes("quicktime")) return "mov";
  if (type.includes("webm")) return "webm";
  if (type.includes("mpeg")) return "mp3";
  if (type.includes("ogg")) return "ogg";
  if (type.includes("wav")) return "wav";
  if (type.includes("pdf")) return "pdf";
  return "bin";
}

function dbTypeFor(type: string): string {
  return type === "image" ? "image" : "text";
}

function uploadName(upload: PendingUpload): string {
  return upload.display_name || upload.file_name || upload.message_id;
}

function localMarker(type: string, messageId: string, name: string, size: number): string {
  if (type === "video") return `VIDEO_URL:UPLOAD:${messageId}`;
  if (type === "audio") return `AUDIO_URL:UPLOAD:${messageId}`;
  if (type === "file") return `FILE_URL:UPLOAD:${messageId}|${name}|${size}`;
  return `UPLOAD:${messageId}`;
}

function remoteContent(
  type: string,
  url: string,
  caption: string | null,
  name: string,
  size: number,
): { body: string; type: string } {
  let body = url;
  if (type === "audio") body = `AUDIO_URL:${url}`;
  if (type === "video") body = `VIDEO_URL:${url}`;
  if (type === "file") body = `FILE_URL:${url}|${name}|${size}`;
  if (caption?.trim() && (type === "image" || type === "video")) {
    body = `${body}|CAPTION:${caption.trim()}`;
  }
  return { body, type: dbTypeFor(type) };
}

/**
 * Upload with byte-level progress. `supabase-js` v2 does not expose upload
 * progress, so this talks to the Storage REST endpoint directly. If the
 * endpoint/CORS behaves differently than expected, it falls back to the
 * official client with the same object name (idempotent upsert).
 */
async function uploadWithProgress(
  messageId: string,
  fileName: string,
  blob: Blob,
): Promise<string> {
  if (SUPABASE_URL && SUPABASE_ANON_KEY) {
    try {
      const { data: sessionData } = await supabase.auth.getSession();
      const token = sessionData.session?.access_token;

      await new Promise<void>((resolve, reject) => {
        const xhr = new XMLHttpRequest();
        xhr.open("POST", `${SUPABASE_URL}/storage/v1/object/${BUCKET}/${encodeURIComponent(fileName)}`);
        xhr.timeout = UPLOAD_TIMEOUT_MS;
        xhr.setRequestHeader("apikey", SUPABASE_ANON_KEY);
        if (token) xhr.setRequestHeader("Authorization", `Bearer ${token}`);
        xhr.setRequestHeader("x-upsert", "true");
        xhr.setRequestHeader("cache-control", "max-age=31536000");
        xhr.setRequestHeader("content-type", blob.type || "application/octet-stream");

        xhr.upload.onprogress = (event) => {
          if (event.lengthComputable) updateUploadProgress(messageId, event.loaded, event.total);
        };
        xhr.onload = () => {
          if (xhr.status >= 200 && xhr.status < 300) {
            resolve();
            return;
          }
          let message = `upload failed (${xhr.status})`;
          try {
            const payload = JSON.parse(xhr.responseText) as { message?: string; error?: string; code?: string };
            message = payload.message || payload.error || message;
            reject(new UploadError(message, xhr.status, payload.code));
          } catch {
            reject(new UploadError(message, xhr.status));
          }
        };
        xhr.onerror = () => reject(new UploadError("network error during upload", 0));
        xhr.ontimeout = () => reject(new UploadError("upload timed out", 0));
        xhr.send(blob);
      });

      noteBackendReachable();
      return publicUrlFor(fileName);
    } catch (error) {
      const failure = classifySendError(error as { status?: number; message?: string; name?: string });
      // A transport/CORS failure may only affect our hand-rolled XHR. Try the
      // official client once before giving up; it uses the same object name.
      if (!(failure.kind === "timeout" || failure.kind === "network" || (error as UploadError).status === 0)) {
        throw error;
      }
      console.warn("[media] XHR upload failed, falling back to supabase-js:", failure.message);
    }
  }

  const { error } = await supabase.storage.from(BUCKET).upload(fileName, blob, {
    upsert: true,
    contentType: blob.type || "application/octet-stream",
    cacheControl: "31536000",
  });
  if (error) {
    throw new UploadError(error.message, (error as { status?: number }).status);
  }
  noteBackendReachable();
  return publicUrlFor(fileName);
}

function publicUrlFor(fileName: string): string {
  const { data } = supabase.storage.from(BUCKET).getPublicUrl(fileName);
  return data.publicUrl;
}

/** Add one media message: durable first, then upload in the background. */
export async function queueMediaMessage(input: QueueMediaInput): Promise<string> {
  const messageId = newId();
  const createdAt = new Date().toISOString();
  const prepared =
    input.type === "image"
      ? await prepareImageForUpload(input.file)
      : {
          blob: input.file,
          mimeType: input.file.type || "application/octet-stream",
          extension: extensionOf(input.file),
        };

  const originalName = (input.file as File).name || `${input.type}-${messageId}.${prepared.extension}`;
  const fileName = `${messageId}.${prepared.extension}`;
  const size = prepared.blob.size;
  const caption = input.caption?.trim() || null;
  const marker = localMarker(input.type, messageId, originalName, size);

  const upload: PendingUpload = {
    message_id: messageId,
    conversation_id: input.conversationId,
    sender_id: input.senderId,
    type: input.type,
    file_name: fileName,
    display_name: originalName,
    mime_type: prepared.mimeType,
    file_size: size,
    blob: prepared.blob,
    caption,
    created_at: createdAt,
    attempts: 0,
    next_attempt_at: Date.now(),
    last_error: null,
    last_error_kind: null,
  };

  try {
    await savePendingUpload(upload, {
      id: messageId,
      conversation_id: input.conversationId,
      sender_id: input.senderId,
      body: marker,
      type: dbTypeFor(input.type),
      status: "uploading",
      created_at: createdAt,
    });
  } catch (error) {
    console.error("[media] could not persist upload:", error);
    reportUpload({
      id: messageId,
      name: originalName,
      state: "failed",
      percent: null,
      error: "Device storage is full — this file could not be queued.",
    });
    throw new Error("Device storage is full — this file could not be queued.");
  }

  reportUpload({ id: messageId, name: originalName, state: "queued", percent: 0 });
  void drainUploads();
  return messageId;
}

let drainInFlight = false;
let drainAgain = false;
let retryTimer: ReturnType<typeof setTimeout> | null = null;
let retryAt = 0;

function scheduleRetry(delayMs: number): void {
  const at = Date.now() + delayMs;
  if (retryTimer && retryAt <= at) return;
  if (retryTimer) clearTimeout(retryTimer);
  retryAt = at;
  retryTimer = setTimeout(() => {
    retryTimer = null;
    retryAt = 0;
    void drainUploads();
  }, delayMs);
}

/** Resume every persisted upload; safe to call from mount/online/visibility. */
export async function drainUploads(): Promise<void> {
  if (drainInFlight) {
    drainAgain = true;
    return;
  }
  drainInFlight = true;
  try {
    if (typeof navigator !== "undefined" && !navigator.onLine) {
      noteBackendUnreachable();
      return;
    }

    const uploads = await listPendingUploads();
    let nextDue = Infinity;

    for (const upload of uploads) {
      const dueIn = upload.next_attempt_at - Date.now();
      if (dueIn > 0) {
        if (upload.last_error_kind === "validation") {
          reportUpload({
            id: upload.message_id,
            name: uploadName(upload),
            state: "failed",
            percent: null,
            error: upload.last_error,
          });
          continue;
        }
        nextDue = Math.min(nextDue, dueIn);
        continue;
      }

      const attempts = upload.attempts + 1;
      reportUpload({
        id: upload.message_id,
        name: uploadName(upload),
        state: "uploading",
        percent: null,
      });

      try {
        const url = await uploadWithProgress(upload.message_id, upload.file_name, upload.blob);
        const content = remoteContent(upload.type, url, upload.caption, upload.display_name, upload.file_size);
        await finishPendingUpload(upload.message_id, content.body, content.type);

        reportUpload({
          id: upload.message_id,
          name: uploadName(upload),
          state: "uploading",
          percent: 100,
        });
        setTimeout(() => clearUpload(upload.message_id), 1_200);
        // Background drain: a slow push must not hold up the next file.
        void drainOutbox(upload.conversation_id, upload.sender_id);
      } catch (error) {
        const failure = classifySendError(error as { status?: number; code?: string; message?: string; name?: string });
        if (failure.kind === "timeout" || failure.kind === "network") {
          noteBackendUnreachable();
        } else {
          noteBackendReachable();
        }

        if (!failure.retryable) {
          await markMessageFailed(upload.message_id);
          await updatePendingUpload(upload.message_id, {
            attempts,
            next_attempt_at: Number.MAX_SAFE_INTEGER,
            last_error: failure.message,
            last_error_kind: failure.kind,
          });
          reportUpload({
            id: upload.message_id,
            name: uploadName(upload),
            state: "failed",
            percent: null,
            error: failure.message,
          });
          continue;
        }

        const delay = Math.max(
          computeBackoff(attempts, { baseMs: 3_000, maxMs: MAX_BACKOFF_MS, jitter: 0.25 }),
          failure.retryAfterMs ?? 0,
        );
        await updatePendingUpload(upload.message_id, {
          attempts,
          next_attempt_at: Date.now() + delay,
          last_error: failure.message,
          last_error_kind: failure.kind,
        });
        reportUpload({
          id: upload.message_id,
          name: uploadName(upload),
          state: "queued",
          percent: null,
          error: failure.message,
        });
        nextDue = Math.min(nextDue, delay);
      }
    }

    if (nextDue !== Infinity) scheduleRetry(nextDue);
  } finally {
    drainInFlight = false;
    if (drainAgain) {
      drainAgain = false;
      void drainUploads();
    }
  }
}

/** Tap-to-retry on a failed media bubble / upload banner. */
export async function retryMediaUpload(messageId: string): Promise<boolean> {
  const upload = await getPendingUpload(messageId);
  if (!upload) return false;

  await markMessageUploading(messageId);
  await updatePendingUpload(messageId, {
    attempts: 0,
    next_attempt_at: Date.now(),
    last_error: null,
    last_error_kind: null,
  });
  reportUpload({
    id: messageId,
    name: uploadName(upload),
    state: "queued",
    percent: 0,
  });
  if (retryTimer) {
    clearTimeout(retryTimer);
    retryTimer = null;
    retryAt = 0;
  }
  await drainUploads();
  return true;
}

/** Restore the failed/queued banner state after a reload, then resume. */
export async function hydrateUploadQueue(): Promise<void> {
  try {
    const uploads = await listPendingUploads();
    for (const upload of uploads) {
      if (upload.last_error_kind === "validation") {
        reportUpload({
          id: upload.message_id,
          name: uploadName(upload),
          state: "failed",
          percent: null,
          error: upload.last_error,
        });
      } else if (upload.attempts > 0) {
        reportUpload({
          id: upload.message_id,
          name: uploadName(upload),
          state: "queued",
          percent: 0,
        });
      }
    }
    await drainUploads();
  } catch (error) {
    console.warn("[media] upload queue hydrate skipped:", error);
  }
}

/** Logout/re-account: drop any persisted upload that failed permanently. */
export async function discardPendingUpload(messageId: string): Promise<void> {
  await removePendingUpload(messageId);
  clearUpload(messageId);
}
