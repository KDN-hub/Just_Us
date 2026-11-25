"use client";

// ============================================================
//  useSyncEngine — starts the background network work.
//
//  Mount: resume media uploads, kick a delta sync, drain the
//  outbox (the chat screen renders from Dexie meanwhile).
//  Online: verify the backend actually answers, then sync.
//  Visible / bfcache restore: sync if the last one is older
//  than 30 s.
//  While open + visible: one slow safety sync every 2 min —
//  a mobile socket can die without any event; Postgres is the
//  recovery source of truth.
//
//  Socket-level reconnect is owned by lib/realtime; this hook
//  only decides when data is (re)pulled.
// ============================================================

import { useEffect } from "react";
import { supabase } from "@/lib/supabase";
import { useChatStore } from "@/hooks/useChatStore";
import { requestPersistentStorage } from "@/lib/pwa";
import { drainOutbox, syncConversation } from "@/lib/sync";
import { hydrateUploadQueue, drainUploads } from "@/lib/mediaQueue";
import {
  noteBackendUnreachable,
  probeBackend,
  subscribeBackendStatus,
} from "@/lib/connectivity";
import { getRealtimeStatus } from "@/lib/realtime";

const VISIBILITY_SYNC_MS = 30_000;
const SAFETY_SYNC_MS = 120_000;
const PROBE_MAX_BACKOFF_MS = 60_000;

export function useSyncEngine(conversationId: string, myId: string): void {
  useEffect(() => {
    // Durable storage for IndexedDB (all messages + queued files live there).
    void requestPersistentStorage();

    if (!myId) return;

    let lastKickAt = 0;
    let probeTimer: ReturnType<typeof setTimeout> | null = null;
    let probeAttempts = 0;
    let disposed = false;

    const kick = () => {
      lastKickAt = Date.now();
      void syncConversation(conversationId);
      void drainOutbox(conversationId, myId);
      void drainUploads();
    };

    const clearProbeTimer = () => {
      if (probeTimer) clearTimeout(probeTimer);
      probeTimer = null;
    };

    const verifyThenKick = async (attempt = 0) => {
      clearProbeTimer();
      const reachable = await probeBackend(conversationId, true);
      if (disposed) return;
      if (reachable) {
        probeAttempts = 0;
        kick();
        return;
      }
      useChatStore.getState().setReconnecting(true);
      probeAttempts = attempt + 1;
      const delay = Math.min(PROBE_MAX_BACKOFF_MS, 2_000 * 2 ** Math.min(probeAttempts, 5));
      probeTimer = setTimeout(() => void verifyThenKick(probeAttempts), Math.round(delay * (0.8 + Math.random() * 0.4)));
    };

    const goOnline = () => {
      useChatStore.getState().setIsOnline(true);
      // Don't paint "Reconnecting" optimistically: a healthy socket can have
      // survived the blip. verifyThenKick sets it only if the probe really fails.
      void verifyThenKick();
    };

    const goOffline = () => {
      noteBackendUnreachable();
      useChatStore.getState().setIsOnline(false);
      useChatStore.getState().setReconnecting(false);
      clearProbeTimer();
    };

    const onVisibility = () => {
      if (document.hidden) return;
      if (Date.now() - lastKickAt > VISIBILITY_SYNC_MS) kick();
    };

    // bfcache restore does not always fire visibilitychange.
    const onPageShow = () => {
      if (typeof navigator !== "undefined" && !navigator.onLine) {
        useChatStore.getState().setIsOnline(false);
        useChatStore.getState().setReconnecting(false);
        return;
      }
      useChatStore.getState().setIsOnline(true);
      if (Date.now() - lastKickAt > VISIBILITY_SYNC_MS) kick();
    };

    const unsubscribeStatus = subscribeBackendStatus((status) => {
      if (status === "unreachable" && typeof navigator !== "undefined" && navigator.onLine) {
        useChatStore.getState().setReconnecting(true);
      } else if (status === "reachable" && getRealtimeStatus() === "connected") {
        // The API answers and the socket is joined: nothing left to reconnect.
        useChatStore.getState().setReconnecting(false);
      }
    });

    const { data: authSubscription } = supabase.auth.onAuthStateChange((event) => {
      // A refreshed/subsequently valid session should resume the queue without
      // waiting for the next safety tick.
      if (event === "SIGNED_IN" || event === "TOKEN_REFRESHED") kick();
    });

    // Resume any upload that was persisted before the app closed, then sync.
    void hydrateUploadQueue();
    kick();

    window.addEventListener("online", goOnline);
    window.addEventListener("offline", goOffline);
    window.addEventListener("pageshow", onPageShow);
    document.addEventListener("visibilitychange", onVisibility);

    const safetyInterval = setInterval(() => {
      if (!document.hidden && navigator.onLine && Date.now() - lastKickAt >= SAFETY_SYNC_MS) {
        kick();
      }
    }, SAFETY_SYNC_MS);

    return () => {
      disposed = true;
      clearProbeTimer();
      unsubscribeStatus();
      authSubscription.subscription.unsubscribe();
      window.removeEventListener("online", goOnline);
      window.removeEventListener("offline", goOffline);
      window.removeEventListener("pageshow", onPageShow);
      document.removeEventListener("visibilitychange", onVisibility);
      clearInterval(safetyInterval);
    };
  }, [conversationId, myId]);
}
