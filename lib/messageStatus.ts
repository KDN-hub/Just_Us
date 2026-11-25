// ============================================================
//  Just Us — message status + retry helpers (pure)
//
//  Kept free of Dexie/Supabase imports so the rules can be
//  unit-tested in Node and reused by the local DB and the
//  outbox drain loop.
// ============================================================

/** 'pending', 'uploading' and 'failed' are local-only; Postgres only knows sent/delivered/read. */
export type LocalMessageStatus = "pending" | "uploading" | "sent" | "delivered" | "read" | "failed";

export const STATUS_RANK: Record<LocalMessageStatus, number> = {
  failed: 0,
  uploading: 0,
  pending: 0,
  sent: 1,
  delivered: 2,
  read: 3,
};

/** A status never moves backwards when local and remote copies disagree. */
export function higherStatus(a: LocalMessageStatus, b: LocalMessageStatus): LocalMessageStatus {
  return STATUS_RANK[b] > STATUS_RANK[a] ? b : a;
}

export function normalizeRemoteStatus(status: string | null | undefined): LocalMessageStatus {
  if (status === "delivered" || status === "read") return status;
  return "sent";
}

// ── Send-error classification ───────────────────────────────
// The outbox must distinguish "try again in a moment" from
// "this can never succeed". The old behaviour marked every
// error as failed, which put red retry icons on messages that
// only hit a tunnel or a sleeping laptop.

export type SendErrorKind =
  | "offline"
  | "network"
  | "timeout"
  | "rate-limit"
  | "server"
  | "auth"
  | "validation"
  | "duplicate"
  | "unknown";

export interface SendFailure {
  kind: SendErrorKind;
  /** True when the outbox should keep the message queued and retry automatically. */
  retryable: boolean;
  /** Minimum delay before the next attempt (ms), on top of normal backoff. */
  retryAfterMs?: number;
  message: string;
}

export interface SendErrorInput {
  code?: string | null;
  status?: number | null;
  message?: string | null;
  name?: string | null;
}

const DUPLICATE_CODES = new Set(["23505"]);
const VALIDATION_CODES = new Set([
  "23503", // foreign key — usually a bad/stale client id
  "23514", // check constraint
  "22P02", // invalid text representation (bad UUID etc.)
  "42501", // RLS / permission — permanent for this session
  "PGRST204", // column not found
]);

const PERMANENT_HTTP = new Set([400, 401, 403, 404, 409, 413, 415, 422]);
const RETRYABLE_HTTP = new Set([408, 425, 429, 500, 502, 503, 504]);

function isFetchFailure(error: SendErrorInput | null | undefined): boolean {
  if (!error) return false;
  const message = (error.message ?? "").toLowerCase();
  const name = (error.name ?? "").toLowerCase();
  return (
    name === "aborterror" ||
    name === "timeouterror" ||
    name === "typeerror" ||
    message.includes("failed to fetch") ||
    message.includes("networkerror") ||
    message.includes("network request failed") ||
    message.includes("load failed") ||
    message.includes("fetch failed") ||
    message.includes("timed out") ||
    message.includes("aborted")
  );
}

/**
 * Maps a Supabase/PostgREST/fetch error to a retry decision.
 *
 * `offline` is passed explicitly because `navigator.onLine === false` is a
 * policy choice (do not spend data), not a server error.
 */
export function classifySendError(error: SendErrorInput | null | undefined): SendFailure {
  const message = error?.message ?? "unknown error";
  const code = error?.code ?? null;
  const status = error?.status ?? null;

  if (code && DUPLICATE_CODES.has(code)) {
    // Same client-generated UUID already exists: the earlier attempt succeeded.
    return { kind: "duplicate", retryable: false, message };
  }

  if (isFetchFailure(error)) {
    return { kind: "timeout", retryable: true, message };
  }

  if (status === 429) {
    return { kind: "rate-limit", retryable: true, retryAfterMs: 15_000, message };
  }

  // Known schema/permission codes win over the generic HTTP status: PostgREST
  // reports RLS denials as 42501 with status 403, which is not a stale token.
  if (code && VALIDATION_CODES.has(code)) {
    return { kind: "validation", retryable: false, message };
  }

  if (status === 401 || status === 403) {
    // A 403 with an explicit policy message is a permission problem, not an
    // expired session (Storage sometimes omits the PostgREST code).
    if (status === 403 && /row-level security|permission|not authorized|not allowed/i.test(message)) {
      return { kind: "validation", retryable: false, message };
    }
    return { kind: "auth", retryable: true, retryAfterMs: 60_000, message };
  }

  if (status !== null && RETRYABLE_HTTP.has(status)) {
    return { kind: "server", retryable: true, message };
  }

  if (status !== null && PERMANENT_HTTP.has(status) && !RETRYABLE_HTTP.has(status)) {
    return { kind: "validation", retryable: false, message };
  }

  // Unknown errors are treated as transient for a bounded number of attempts by
  // the outbox; this function itself does not know the attempt count.
  return { kind: "unknown", retryable: true, message };
}

export function offlineFailure(): SendFailure {
  return { kind: "offline", retryable: true, message: "offline" };
}

export interface BackoffOptions {
  baseMs?: number;
  maxMs?: number;
  /** 0.2 = ±20% jitter. */
  jitter?: number;
  random?: () => number;
}

/** Capped exponential backoff with jitter. `attempt` is 1-based. */
export function computeBackoff(attempt: number, options: BackoffOptions = {}): number {
  const { baseMs = 1_000, maxMs = 30_000, jitter = 0.2, random = Math.random } = options;
  const safeAttempt = Math.max(1, Math.floor(attempt));
  const raw = Math.min(maxMs, baseMs * 2 ** (safeAttempt - 1));
  const factor = 1 - jitter + random() * jitter * 2;
  return Math.max(baseMs, Math.min(maxMs, Math.round(raw * factor)));
}
