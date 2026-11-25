// ============================================================
//  Just Us — Local-first data layer (Dexie / IndexedDB)
//
//  The UI only ever reads messages from here (via useLiveQuery).
//  Supabase is the source of truth for recovery; this DB is the
//  source of truth for rendering.
//
//  Idempotency rule: the message `id` is a client-generated UUID
//  and is the primary key both locally and in Postgres, so retries
//  can never create duplicates.
// ============================================================

import Dexie, { type Table } from "dexie";
import {
  STATUS_RANK,
  higherStatus,
  normalizeRemoteStatus,
  type LocalMessageStatus,
} from "@/lib/messageStatus";

export { STATUS_RANK, higherStatus, normalizeRemoteStatus };
export type { LocalMessageStatus };

export interface LocalMessage {
  id: string;             // client-generated UUID — primary key everywhere
  conversation_id: string;
  sender_id: string;
  body: string;           // maps to the `content` column in Postgres
  type: string;           // 'text' | 'image' | 'sticker' | ...
  created_at: string;     // ISO timestamp; replaced with the server value once confirmed
  status: LocalMessageStatus;
}

/** Outgoing-operation queue. Written by the sync engine, drained in Phase 2. */
export interface OutboxEntry {
  id?: number;
  message_id: string;
  created_at: string;
  attempts: number;
  next_attempt_at: number; // epoch ms
  last_error: string | null;
  /** Set for permanent validation failures so the automatic drain skips them. */
  last_error_kind?: string | null;
}

/**
 * A media file waiting to reach Storage. Persisted before any network work so
 * closing the app (or a failed upload) never loses the attachment or caption.
 */
export interface PendingUpload {
  message_id: string;      // same id as the optimistic LocalMessage (PK)
  conversation_id: string;
  sender_id: string;
  /** Final message type: image | video | audio | file. */
  type: string;
  file_name: string;       // deterministic storage object name (retry-safe)
  /** Original file name shown in the bubble / download (not the storage key). */
  display_name: string;
  mime_type: string;
  file_size: number;
  blob: Blob;
  caption: string | null;
  created_at: string;
  attempts: number;
  next_attempt_at: number;
  last_error: string | null;
  last_error_kind?: string | null;
}

/** Small key/value table for sync bookkeeping (`cursor:<conv>`, `last_synced_at:<conv>`). */
export interface MetaEntry {
  key: string;
  value: string;
  updated_at: string;
}

/** Shape of a row returned by `select(...)` on the Postgres `messages` table. */
export interface SupabaseMessageRow {
  id: string;
  conversation_id?: string | null;
  sender_id?: string | null;
  content?: string | null;
  type?: string | null;
  status?: string | null;
  created_at?: string | null;
}

export interface NewLocalMessage {
  id: string;
  conversation_id: string;
  sender_id: string;
  body: string;
  type: string;
  /** Media rows start as 'uploading' so the outbox never sends their placeholder. */
  status?: LocalMessageStatus;
  created_at?: string;
}

class JustUsDB extends Dexie {
  messages!: Table<LocalMessage, string>;
  outbox!: Table<OutboxEntry, number>;
  uploads!: Table<PendingUpload, string>;
  meta!: Table<MetaEntry, string>;

  constructor() {
    super("just-us");
    this.version(1).stores({
      // The compound index gives the chat timeline sorted by created_at
      // for one conversation, straight out of IndexedDB.
      messages: "&id, conversation_id, created_at, [conversation_id+created_at], status",
      outbox: "++id, message_id, next_attempt_at",
      meta: "&key",
    });
    // v2 adds the durable media-upload queue. Existing rows are untouched.
    this.version(2).stores({
      messages: "&id, conversation_id, created_at, [conversation_id+created_at], status",
      outbox: "++id, message_id, next_attempt_at",
      uploads: "&message_id, next_attempt_at, created_at",
      meta: "&key",
    });
  }
}

// `new Dexie()` does not touch IndexedDB; the store opens on first query,
// which only ever happens inside useLiveQuery (client) or the sync engine.
export const db = new JustUsDB();

// ── Status ordering ─────────────────────────────────────────
// Rules live in lib/messageStatus.ts (pure, unit-tested).

export function fromSupabaseRow(row: SupabaseMessageRow): LocalMessage {
  return {
    id: row.id,
    conversation_id: row.conversation_id ?? "",
    sender_id: row.sender_id ?? "",
    body: row.content ?? "",
    type: row.type ?? "text",
    created_at: row.created_at ?? new Date().toISOString(),
    status: normalizeRemoteStatus(row.status),
  };
}

// ── Message reads ───────────────────────────────────────────

export function getLocalMessage(id: string): Promise<LocalMessage | undefined> {
  return db.messages.get(id);
}

export function getOldestLocalMessage(conversationId: string): Promise<LocalMessage | undefined> {
  return db.messages
    .where("[conversation_id+created_at]")
    .between([conversationId, Dexie.minKey], [conversationId, Dexie.maxKey])
    .first();
}

/**
 * Oldest message that really exists in Postgres. Pending/failed/uploading rows
 * carry device timestamps and (for retried messages) can predate the server
 * history; paging from one of those would skip rows.
 */
export function getOldestSyncedLocalMessage(conversationId: string): Promise<LocalMessage | undefined> {
  return db.messages
    .where("[conversation_id+created_at]")
    .between([conversationId, Dexie.minKey], [conversationId, Dexie.maxKey])
    .filter((m) => m.status !== "pending" && m.status !== "uploading" && m.status !== "failed")
    .first();
}

export function listUnreadFromPartner(conversationId: string, partnerId: string): Promise<LocalMessage[]> {
  return db.messages
    .where("[conversation_id+created_at]")
    .between([conversationId, Dexie.minKey], [conversationId, Dexie.maxKey])
    .filter((m) => m.sender_id === partnerId && m.status !== "read")
    .toArray();
}

/** Newest EDIT:<targetId>:... body for a message, or null if it was never edited. */
export async function getLatestEditContent(conversationId: string, targetId: string): Promise<string | null> {
  const edits = await db.messages
    .where("[conversation_id+created_at]")
    .between([conversationId, Dexie.minKey], [conversationId, Dexie.maxKey])
    .filter((m) => m.type === "text" && m.body.startsWith(`EDIT:${targetId}:`))
    .toArray();
  if (edits.length === 0) return null;
  edits.sort((a, b) => a.created_at.localeCompare(b.created_at));
  return edits[edits.length - 1].body.split(":").slice(2).join(":");
}

/** Messages still waiting to reach Postgres (Phase 2 drains these with backoff). */
export function listPendingLocalMessages(conversationId: string, senderId: string): Promise<LocalMessage[]> {
  return db.messages
    .where("status")
    .anyOf("pending", "failed")
    .filter((m) => m.conversation_id === conversationId && m.sender_id === senderId)
    .sortBy("created_at");
}

// ── Message writes ──────────────────────────────────────────

/** Write an outgoing message locally (appears instantly) with status 'pending'. */
export async function saveLocalMessage(input: NewLocalMessage): Promise<LocalMessage> {
  const message: LocalMessage = {
    ...input,
    created_at: input.created_at ?? new Date().toISOString(),
    status: input.status ?? "pending",
  };
  await db.messages.put(message);
  return message;
}

/**
 * Upsert remote rows by id. Remote content/timestamps win (Postgres is the
 * source of truth); status only ever moves forwards.
 */
export async function mergeRemoteMessages(rows: SupabaseMessageRow[]): Promise<void> {
  if (rows.length === 0) return;
  await db.transaction("rw", db.messages, async () => {
    for (const row of rows) {
      const remote = fromSupabaseRow(row);
      const existing = await db.messages.get(row.id);
      if (!existing) {
        await db.messages.put(remote);
        continue;
      }
      const mergedStatus = higherStatus(existing.status, remote.status);
      // Realtime can deliver the same row more than once (reconnect echo).
      // Avoid a pointless IndexedDB write → no redundant liveQuery render.
      if (
        existing.body === remote.body &&
        existing.type === remote.type &&
        existing.created_at === remote.created_at &&
        existing.conversation_id === remote.conversation_id &&
        existing.sender_id === remote.sender_id &&
        existing.status === mergedStatus
      ) {
        continue;
      }
      await db.messages.put({
        ...existing,
        ...remote,
        status: mergedStatus,
      });
    }
  });
}

/** pending/failed → sent, without downgrading a status the server already confirmed. */
export async function markMessageSent(id: string, serverCreatedAt: string | null): Promise<void> {
  const existing = await db.messages.get(id);
  if (!existing) return;
  const patch: Partial<LocalMessage> = {};
  if (STATUS_RANK[existing.status] <= STATUS_RANK.pending) patch.status = "sent";
  if (serverCreatedAt) patch.created_at = serverCreatedAt;
  if (Object.keys(patch).length > 0) await db.messages.update(id, patch);
}

export async function markMessageFailed(id: string): Promise<void> {
  const existing = await db.messages.get(id);
  if (!existing) return;
  if (STATUS_RANK[existing.status] <= STATUS_RANK.pending) {
    await db.messages.update(id, { status: "failed" });
  }
}

/** Forward-only local status bump (used by the receipt queue). */
export async function markLocalMessagesStatus(ids: string[], status: LocalMessageStatus): Promise<void> {
  if (ids.length === 0) return;
  await db.transaction("rw", db.messages, async () => {
    for (const id of ids) {
      const message = await db.messages.get(id);
      if (!message) continue;
      if (STATUS_RANK[status] > STATUS_RANK[message.status]) {
        await db.messages.update(id, { status });
      }
    }
  });
}

/** Back to the clock icon while a manual retry is in flight. */
export async function markMessagePending(id: string): Promise<void> {
  const existing = await db.messages.get(id);
  if (!existing) return;
  // A stale tap must never undo a server-confirmed status.
  if (STATUS_RANK[existing.status] < STATUS_RANK.sent) {
    await db.messages.update(id, { status: "pending" });
  }
}

/** A durable upload is being attempted again. */
export async function markMessageUploading(id: string): Promise<void> {
  const existing = await db.messages.get(id);
  if (!existing) return;
  if (STATUS_RANK[existing.status] < STATUS_RANK.sent) {
    await db.messages.update(id, { status: "uploading" });
  }
}

// ── Outbox ──────────────────────────────────────────────────

/** Add a message to the send queue. Idempotent: one entry per message. */
export async function enqueueOutbox(messageId: string): Promise<void> {
  await db.transaction("rw", db.outbox, async () => {
    const existing = await db.outbox.where("message_id").equals(messageId).first();
    if (existing) return;
    await db.outbox.add({
      message_id: messageId,
      created_at: new Date().toISOString(),
      attempts: 0,
      next_attempt_at: Date.now(),
      last_error: null,
    });
  });
}

/** Entries in send order (all start due; ties break by insertion id). */
export function listOutbox(): Promise<OutboxEntry[]> {
  return db.outbox.orderBy("next_attempt_at").toArray();
}

export function getOutboxForMessage(messageId: string): Promise<OutboxEntry | undefined> {
  return db.outbox.where("message_id").equals(messageId).first();
}

export async function updateOutbox(id: number, patch: Partial<OutboxEntry>): Promise<void> {
  await db.outbox.update(id, patch);
}

export async function removeOutbox(id: number): Promise<void> {
  await db.outbox.delete(id);
}

// ── Durable media upload queue ──────────────────────────────

export function listPendingUploads(): Promise<PendingUpload[]> {
  return db.uploads.orderBy("next_attempt_at").toArray();
}

export function getPendingUpload(messageId: string): Promise<PendingUpload | undefined> {
  return db.uploads.get(messageId);
}

export function hasPendingUpload(messageId: string): Promise<boolean> {
  return db.uploads.get(messageId).then((upload) => Boolean(upload));
}

/** Store the blob + optimistic message in one transaction where possible. */
export async function savePendingUpload(
  upload: PendingUpload,
  message: NewLocalMessage,
): Promise<void> {
  await db.transaction("rw", db.messages, db.uploads, async () => {
    await db.messages.put({
      ...message,
      created_at: message.created_at ?? upload.created_at,
      status: message.status ?? "uploading",
    });
    await db.uploads.put(upload);
  });
}

export async function updatePendingUpload(
  messageId: string,
  patch: Partial<PendingUpload>,
): Promise<void> {
  await db.uploads.update(messageId, patch);
}

/** Upload succeeded: swap the local marker for the public URL, then let the outbox send it. */
export async function finishPendingUpload(
  messageId: string,
  body: string,
  type: string,
): Promise<void> {
  // One transaction: swap the local marker for the real URL, drop the durable
  // blob, and enqueue the send. A quota error therefore leaves the upload in
  // place for a manual retry instead of leaving a pending message with no
  // outbox row (which could otherwise wait for the next safety sync).
  await db.transaction("rw", db.messages, db.uploads, db.outbox, async () => {
    const message = await db.messages.get(messageId);
    const shouldQueue = !!message && STATUS_RANK[message.status] < STATUS_RANK.sent;
    if (message) {
      const status = shouldQueue ? "pending" : message.status;
      await db.messages.update(messageId, { body, type, status });
    }
    await db.uploads.delete(messageId);

    const stale = await db.outbox.where("message_id").equals(messageId).toArray();
    for (const entry of stale) {
      if (entry.id !== undefined) await db.outbox.delete(entry.id);
    }
    if (shouldQueue) {
      await db.outbox.add({
        message_id: messageId,
        created_at: new Date().toISOString(),
        attempts: 0,
        next_attempt_at: Date.now(),
        last_error: null,
      });
    }
  });
}

export async function removePendingUpload(messageId: string): Promise<void> {
  await db.uploads.delete(messageId);
}

// ── Meta (sync cursor) ──────────────────────────────────────

async function setMeta(key: string, value: string): Promise<void> {
  await db.meta.put({ key, value, updated_at: new Date().toISOString() });
}

async function getMeta(key: string): Promise<string | null> {
  const entry = await db.meta.get(key);
  return entry?.value ?? null;
}

export function getCursor(conversationId: string): Promise<string | null> {
  return getMeta(`cursor:${conversationId}`);
}

export function setCursor(conversationId: string, cursor: string): Promise<void> {
  return setMeta(`cursor:${conversationId}`, cursor);
}

export function getLastSyncedAt(conversationId: string): Promise<string | null> {
  return getMeta(`last_synced_at:${conversationId}`);
}

export function setLastSyncedAt(conversationId: string, at: string): Promise<void> {
  return setMeta(`last_synced_at:${conversationId}`, at);
}

/**
 * The local cache belongs to exactly one app user. If another account signs in
 * on this device (after a sign-out that failed to finish), wipe it before any
 * screen can render one person's messages for the other.
 */
export async function ensureLocalDataOwner(userId: string): Promise<void> {
  const key = "owner:user_id";
  const owner = await getMeta(key);
  if (owner === userId) return;
  if (owner !== null) {
    await db.transaction("rw", db.messages, db.outbox, db.uploads, db.meta, async () => {
      await db.messages.clear();
      await db.outbox.clear();
      await db.uploads.clear();
      await db.meta.clear();
    });
  }
  await setMeta(key, userId);
}

/** Debug helper: wipe the local database (next sync re-backfills from Postgres). */
export async function clearLocalData(): Promise<void> {
  await db.transaction("rw", db.messages, db.outbox, db.uploads, db.meta, async () => {
    await db.messages.clear();
    await db.outbox.clear();
    await db.uploads.clear();
    await db.meta.clear();
  });
}
