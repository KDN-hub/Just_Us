// ============================================================
//  Just Us — backend reachability (not just navigator.onLine)
//
//  `navigator.onLine` only says a network interface exists. A
//  phone can be connected to Wi-Fi with no internet, a tunnel
//  can swallow packets, or Supabase can be unreachable while
//  other sites load. This module answers a narrower question:
//  "did the API actually reply recently?"
//
//  The probe is a single-row authorized SELECT (a few hundred
//  bytes) with a hard timeout, rate-limited to one every 20 s.
//  It is never on a render path.
// ============================================================

import { supabase } from "@/lib/supabase";

export type BackendStatus = "unknown" | "reachable" | "unreachable";

const PROBE_MIN_INTERVAL_MS = 20_000;
const PROBE_TIMEOUT_MS = 8_000;

let status: BackendStatus = "unknown";
let lastProbeAt = 0;
let inFlight: Promise<boolean> | null = null;
const listeners = new Set<(status: BackendStatus) => void>();

function emit(next: BackendStatus): void {
  if (status === next) return;
  status = next;
  listeners.forEach((listener) => listener(status));
}

export function getBackendStatus(): BackendStatus {
  return status;
}

export function subscribeBackendStatus(listener: (status: BackendStatus) => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** Called by anything that got a real reply from Postgres. */
export function noteBackendReachable(): void {
  lastProbeAt = Date.now();
  emit("reachable");
}

/** Called only for network/timeout failures, never for auth/RLS errors. */
export function noteBackendUnreachable(): void {
  emit("unreachable");
}

function looksLikeNetworkFailure(error: { message?: string | null; name?: string | null } | null): boolean {
  if (!error) return false;
  const message = (error.message ?? "").toLowerCase();
  const name = (error.name ?? "").toLowerCase();
  return (
    name === "aborterror" ||
    name === "typeerror" ||
    message.includes("failed to fetch") ||
    message.includes("network") ||
    message.includes("load failed") ||
    message.includes("fetch failed") ||
    message.includes("aborted") ||
    message.includes("timeout")
  );
}

async function runProbe(conversationId: string): Promise<boolean> {
  if (typeof navigator !== "undefined" && !navigator.onLine) {
    emit("unreachable");
    return false;
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), PROBE_TIMEOUT_MS);
  try {
    const { error } = await supabase
      .from("messages")
      .select("id")
      .eq("conversation_id", conversationId)
      .limit(1)
      .abortSignal(controller.signal);

    if (!error) {
      emit("reachable");
      return true;
    }

    // Any PostgREST error other than a transport failure means the server
    // answered; auth/session problems are handled by the auth layer.
    if (!looksLikeNetworkFailure(error)) {
      emit("reachable");
      return true;
    }
    emit("unreachable");
    return false;
  } catch (error) {
    if (!looksLikeNetworkFailure(error as { message?: string | null; name?: string | null })) {
      // Unknown but non-transport error — do not claim the network is down.
      emit("reachable");
      return true;
    }
    emit("unreachable");
    return false;
  } finally {
    clearTimeout(timer);
    lastProbeAt = Date.now();
  }
}

/**
 * Cheap reachability check. Concurrent callers share one probe; a probe made
 * less than 20 s ago is reused unless `force` is set.
 */
export function probeBackend(conversationId: string, force = false): Promise<boolean> {
  if (inFlight) return inFlight;
  if (!force && lastProbeAt > 0 && Date.now() - lastProbeAt < PROBE_MIN_INTERVAL_MS) {
    return Promise.resolve(status !== "unreachable");
  }
  inFlight = runProbe(conversationId).finally(() => {
    inFlight = null;
  });
  return inFlight;
}
