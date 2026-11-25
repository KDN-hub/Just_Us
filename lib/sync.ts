// ============================================================
//  Just Us — Sync engine
//
//  UI  <-  Dexie (local DB)  <-  this module  <->  Supabase  <->  Postgres
//
//  Two jobs, both background-only (never block a render):
//   1. syncConversation()  — cursor-based delta pull from Postgres
//   2. sendLocalMessage()   — save locally, queue in the outbox, drain
//      drainOutbox()         — idempotent push with capped backoff
//      retryOutboxMessage()  — tap-to-retry from the bubble UI
//
//  Errors are classified: a tunnel or a sleeping laptop keeps the
//  message queued (clock icon, automatic retry); only a permanent
//  validation failure turns it red with a manual retry action.
// ============================================================

import { supabase } from "@/lib/supabase";
import {
  enqueueOutbox,
  getCursor,
  getLocalMessage,
  getOutboxForMessage,
  hasPendingUpload,
  listOutbox,
  listPendingLocalMessages,
  markMessageFailed,
  markMessagePending,
  markMessageSent,
  mergeRemoteMessages,
  removeOutbox,
  saveLocalMessage,
  setCursor,
  setLastSyncedAt,
  updateOutbox,
  type LocalMessage,
  type NewLocalMessage,
  type SupabaseMessageRow,
} from "@/lib/db";
import {
  classifySendError,
  computeBackoff,
  offlineFailure,
  type SendErrorKind,
} from "@/lib/messageStatus";
import {
  noteBackendReachable,
  noteBackendUnreachable,
} from "@/lib/connectivity";

const SYNC_BATCH = 500;      // rows per delta fetch
const RECENT_WINDOW = 25;    // rows refreshed per sync (catches missed receipts)
const REQUEST_TIMEOUT_MS = 15_000;
const MESSAGE_COLUMNS = "id, conversation_id, sender_id, content, type, status, created_at";

// ── Delta sync ──────────────────────────────────────────────

interface QueryErrorShape {
  code?: string | null;
  status?: number | null;
  message?: string | null;
  name?: string | null;
}

function isTransportFailure(error: QueryErrorShape | null | undefined): boolean {
  return classifySendError(error).kind === "timeout" || classifySendError(error).kind === "network";
}

async function selectRows(
  conversationId: string,
  options: { gte?: string; lt?: string; newestFirst?: boolean; limit: number },
): Promise<SupabaseMessageRow[]> {
  let query = supabase
    .from("messages")
    .select(MESSAGE_COLUMNS)
    .eq("conversation_id", conversationId);

  if (options.gte) query = query.gte("created_at", options.gte);
  if (options.lt) query = query.lt("created_at", options.lt);

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
  try {
    const { data, error } = await query
      .order("created_at", { ascending: !options.newestFirst })
      .limit(options.limit)
      .abortSignal(controller.signal);

    if (error) {
      if (isTransportFailure(error)) noteBackendUnreachable();
      else noteBackendReachable();
      const wrapped = new Error(`message fetch failed: ${error.message}`) as Error & QueryErrorShape;
      wrapped.code = error.code;
      throw wrapped;
    }
    noteBackendReachable();
    return (data ?? []) as unknown as SupabaseMessageRow[];
  } catch (error) {
    if (isTransportFailure(error as QueryErrorShape)) noteBackendUnreachable();
    throw error;
  } finally {
    clearTimeout(timer);
  }
}

function newestCreatedAt(rows: SupabaseMessageRow[]): string | null {
  let newest: string | null = null;
  for (const row of rows) {
    const at = row.created_at ?? null;
    if (at && (!newest || at > newest)) newest = at;
  }
  return newest;
}

const syncInFlight = new Map<string, Promise<void>>();

/**
 * Pull everything newer than meta.cursor from Postgres and merge it into Dexie.
 * Coalesced per conversation: concurrent callers share one in-flight run.
 */
export function syncConversation(conversationId: string): Promise<void> {
  const existing = syncInFlight.get(conversationId);
  if (existing) return existing;
  const run = doSync(conversationId).finally(() => {
    syncInFlight.delete(conversationId);
  });
  syncInFlight.set(conversationId, run);
  return run;
}

async function doSync(conversationId: string): Promise<void> {
  if (typeof navigator !== "undefined" && !navigator.onLine) {
    noteBackendUnreachable();
    return;
  }

  try {
    const cursor = await getCursor(conversationId);

    if (!cursor) {
      // First run on this device: backfill the most recent messages only.
      const recent = await selectRows(conversationId, { newestFirst: true, limit: RECENT_WINDOW });
      await mergeRemoteMessages(recent);
      const newest = newestCreatedAt(recent);
      if (newest) await setCursor(conversationId, newest);
      await setLastSyncedAt(conversationId, new Date().toISOString());
      return;
    }

    // Refresh the latest window so read/delivered receipts missed while
    // offline are picked up (UPDATEs do not change created_at).
    const recent = await selectRows(conversationId, { newestFirst: true, limit: RECENT_WINDOW });
    await mergeRemoteMessages(recent);

    // Pull everything at-or-after the cursor, oldest first, in batches.
    // Re-fetching the boundary row is deliberate: merging by id is idempotent.
    let from = cursor;
    let newest = cursor;
    for (;;) {
      const batch = await selectRows(conversationId, { gte: from, limit: SYNC_BATCH });
      await mergeRemoteMessages(batch);
      if (batch.length === 0) break;

      const batchNewest = newestCreatedAt(batch) ?? from;
      if (batchNewest > newest) newest = batchNewest;
      if (batch.length < SYNC_BATCH) break;
      if (batchNewest <= from) break; // stuck on a timestamp boundary — merge already deduped
      from = batchNewest;
    }

    if (newest > cursor) await setCursor(conversationId, newest);
    await setLastSyncedAt(conversationId, new Date().toISOString());
  } catch (err) {
    // Background sync is best-effort; realtime + the next sync will catch up.
    console.error("[sync] delta sync failed:", err);
  }
}

// ── Outgoing messages ───────────────────────────────────────

export interface SendResult {
  ok: boolean;
  error?: string;
  kind?: SendErrorKind;
  retryable?: boolean;
  retryAfterMs?: number;
}

/**
 * One idempotent push attempt for a local message. If the same UUID already
 * exists in Postgres (retry after an uncertain failure, or another device
 * flushing the same queue), ignoreDuplicates turns the conflict into a no-op.
 */
export async function sendPendingMessage(message: LocalMessage): Promise<SendResult> {
  if (typeof navigator !== "undefined" && !navigator.onLine) {
    noteBackendUnreachable();
    const failure = offlineFailure();
    return {
      ok: false,
      error: failure.message,
      kind: failure.kind,
      retryable: failure.retryable,
      retryAfterMs: failure.retryAfterMs,
    };
  }

  const row = {
    id: message.id,
    conversation_id: message.conversation_id,
    sender_id: message.sender_id,
    type: message.type,
    content: message.body,
    status: "sent",
  };

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
  try {
    let { data, error } = await supabase
      .from("messages")
      .upsert(row, { onConflict: "id", ignoreDuplicates: true })
      .select("created_at")
      .abortSignal(controller.signal);

    // Fallback for databases whose messages_type_check predates migration 010.
    if (error && error.code === "23514" && message.type === "sticker") {
      const fallback = await supabase
        .from("messages")
        .upsert(
          { ...row, type: "text", content: `STICKER:${message.body}` },
          { onConflict: "id", ignoreDuplicates: true },
        )
        .select("created_at")
        .abortSignal(controller.signal);
      data = fallback.data;
      error = fallback.error;
    }

    if (error) {
      const failure = classifySendError(error);
      if (failure.kind === "duplicate") {
        // The first attempt reached Postgres; the response was lost.
        await markMessageSent(message.id, null);
        noteBackendReachable();
        return { ok: true, kind: "duplicate" };
      }

      console.error("[sync] send failed:", failure.kind, error.message);
      if (failure.kind === "timeout" || failure.kind === "network") {
        noteBackendUnreachable();
      } else {
        noteBackendReachable();
      }
      if (!failure.retryable) await markMessageFailed(message.id);
      return {
        ok: false,
        error: error.message,
        kind: failure.kind,
        retryable: failure.retryable,
        retryAfterMs: failure.retryAfterMs,
      };
    }

    const inserted = (data ?? []) as { created_at?: string | null }[];
    await markMessageSent(message.id, inserted[0]?.created_at ?? null);
    noteBackendReachable();
    return { ok: true };
  } catch (error) {
    const failure = classifySendError(error as QueryErrorShape);
    if (failure.kind === "timeout" || failure.kind === "network") {
      noteBackendUnreachable();
    } else {
      noteBackendReachable();
    }
    if (!failure.retryable) await markMessageFailed(message.id);
    return {
      ok: false,
      error: failure.message,
      kind: failure.kind,
      retryable: failure.retryable,
      retryAfterMs: failure.retryAfterMs,
    };
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Save an outgoing message to Dexie (instant UI, status 'pending'), queue it
 * in the outbox, and kick the drain loop. Nothing here waits on the network.
 */
export async function sendLocalMessage(input: NewLocalMessage): Promise<LocalMessage> {
  const local = await saveLocalMessage(input);
  try {
    await enqueueOutbox(local.id);
  } catch (error) {
    // The bubble is already durable; don't pretend the send vanished. Mark it
    // failed so the normal retry action is available once storage recovers.
    console.error("[sync] could not add message to outbox:", error);
    await markMessageFailed(local.id).catch(() => {});
    return local;
  }
  void drainOutbox(local.conversation_id, local.sender_id);
  return local;
}

// ── Outbox drain (capped exponential backoff + jitter) ──────

const MAX_BACKOFF_MS = 60_000;
const MAX_AUTH_BACKOFF_MS = 5 * 60_000;
const MAX_UNKNOWN_ATTEMPTS = 8;

let drainInFlight = false;
let drainAgain = false;
let retryTimer: ReturnType<typeof setTimeout> | null = null;
let retryAt = 0;

function scheduleRetry(delayMs: number, conversationId: string, senderId: string): void {
  const at = Date.now() + delayMs;
  if (retryTimer && retryAt <= at) return; // an earlier retry is already booked
  if (retryTimer) clearTimeout(retryTimer);
  retryAt = at;
  retryTimer = setTimeout(() => {
    retryTimer = null;
    retryAt = 0;
    void drainOutbox(conversationId, senderId);
  }, delayMs);
}

/**
 * Push everything in the outbox that is due, oldest first, and book a retry
 * timer for entries still in backoff. Coalesced and safe to call from
 * anywhere: a fresh send, the online event, visibility, or a socket reconnect.
 */
export async function drainOutbox(conversationId: string, senderId: string): Promise<void> {
  if (drainInFlight) {
    drainAgain = true;
    return;
  }
  drainInFlight = true;
  try {
    if (typeof navigator !== "undefined" && !navigator.onLine) return;

    await reconcileOutbox(conversationId, senderId);

    const nextDue = await pushDueEntries();
    if (nextDue !== Infinity) scheduleRetry(nextDue, conversationId, senderId);
  } finally {
    drainInFlight = false;
    if (drainAgain) {
      drainAgain = false;
      void drainOutbox(conversationId, senderId);
    }
  }
}

/**
 * Safety net: pending/failed rows without an outbox entry (written before the
 * outbox existed, or a crash between the two writes) get queued again.
 * Messages with a pending media upload are owned by the upload queue instead.
 */
async function reconcileOutbox(conversationId: string, senderId: string): Promise<void> {
  const waiting = await listPendingLocalMessages(conversationId, senderId);
  if (waiting.length === 0) return;

  const entries = await listOutbox();
  const covered = new Set(entries.map((entry) => entry.message_id));
  for (const message of waiting) {
    if (covered.has(message.id)) continue;
    if (await hasPendingUpload(message.id)) continue;
    await enqueueOutbox(message.id);
  }
}

/** One pass over the queue. Returns ms until the next due entry, or Infinity. */
async function pushDueEntries(): Promise<number> {
  const entries = await listOutbox();
  let nextDue = Infinity;

  for (const entry of entries) {
    if (entry.id === undefined) continue;

    // Permanent failures wait for a deliberate tap-to-retry.
    if (entry.last_error_kind === "validation" || entry.last_error_kind === "unknown-permanent") {
      continue;
    }

    const dueIn = entry.next_attempt_at - Date.now();
    if (dueIn > 0) {
      nextDue = Math.min(nextDue, dueIn);
      continue;
    }

    const message = await getLocalMessage(entry.message_id);
    if (!message) {
      await removeOutbox(entry.id); // orphaned entry
      continue;
    }
    if (message.status === "uploading") {
      // The upload queue will enqueue this row once its URL exists.
      await removeOutbox(entry.id);
      continue;
    }
    if (message.status !== "pending" && message.status !== "failed") {
      await removeOutbox(entry.id); // already confirmed (e.g. realtime echo arrived first)
      continue;
    }

    const attempts = entry.attempts + 1;
    const result = await sendPendingMessage(message);
    if (result.ok) {
      await removeOutbox(entry.id);
      continue;
    }

    // A failed status from an older attempt is allowed to go back to the clock
    // while an automatic retry is still scheduled.
    if (message.status === "failed" && result.retryable) {
      await markMessagePending(message.id);
    }

    const unknownExhausted =
      result.kind === "unknown" && result.retryable && attempts >= MAX_UNKNOWN_ATTEMPTS;

    if (!result.retryable || unknownExhausted) {
      await markMessageFailed(message.id);
      await updateOutbox(entry.id, {
        attempts,
        next_attempt_at: Number.MAX_SAFE_INTEGER,
        last_error: result.error ?? "unknown",
        last_error_kind: unknownExhausted ? "unknown-permanent" : (result.kind ?? "validation"),
      });
      continue;
    }

    const delay = computeBackoff(attempts, {
      baseMs: 2_000,
      maxMs: result.kind === "auth" ? MAX_AUTH_BACKOFF_MS : MAX_BACKOFF_MS,
      jitter: 0.25,
    });
    const retryAfter = result.retryAfterMs ?? 0;
    const wait = Math.max(delay, retryAfter);
    await updateOutbox(entry.id, {
      attempts,
      next_attempt_at: Date.now() + wait,
      last_error: result.error ?? "unknown",
      last_error_kind: result.kind ?? "unknown",
    });
    nextDue = Math.min(nextDue, wait);

    if (typeof navigator !== "undefined" && !navigator.onLine) break; // no point hammering
  }

  return nextDue;
}

/** Tap-to-retry: reset the entry's backoff and attempt it again right now. */
export async function retryOutboxMessage(
  messageId: string,
  conversationId: string,
  senderId: string,
): Promise<void> {
  await markMessagePending(messageId);
  await enqueueOutbox(messageId);

  const entry = await getOutboxForMessage(messageId);
  if (entry?.id !== undefined) {
    await updateOutbox(entry.id, {
      attempts: 0,
      next_attempt_at: Date.now(),
      last_error: null,
      last_error_kind: null,
    });
  }
  if (retryTimer) {
    clearTimeout(retryTimer);
    retryTimer = null;
    retryAt = 0;
  }
  await drainOutbox(conversationId, senderId);
}
