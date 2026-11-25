import { create } from 'zustand';
import { supabase } from '@/lib/supabase';
import {
  getOldestSyncedLocalMessage,
  mergeRemoteMessages,
  type SupabaseMessageRow,
} from '@/lib/db';

const CONVERSATION_ID = "c0000000-0000-0000-0000-000000000003";

export type MessageStatus = "sent" | "delivered" | "read";

/**
 * UI-facing message shape (built by useMessages from the Dexie `LocalMessage`
 * rows). Screens and bubbles keep consuming this exact shape.
 */
export interface Message {
  id: string;
  sender_id: string;
  content: string;
  type: string;
  status: MessageStatus;
  created_at: string;
  pending?: boolean;
  queued?: boolean;
  /** Automatic retry is in progress after at least one failed attempt. */
  retrying?: boolean;
  /** Send failed after a real attempt — the bubble shows a tap-to-retry icon. */
  failed?: boolean;
  reactions?: Record<string, string>; // sender_id -> emoji
  reply_to?: string;
  reply_to_text?: string;
  reply_to_sender_id?: string;
  is_pinned?: boolean;
  is_edited?: boolean;
  is_deleted?: boolean;
}

export interface CallLogEntry {
  id: string;
  caller_id: string;
  type: "voice" | "video";
  status: "missed" | "answered" | "declined" | null;
  started_at: string;
  ended_at: string | null;
  duration_seconds: number | null;
}

export type TimelineItem =
  | { kind: "message"; data: Message; time: string }
  | { kind: "call"; data: CallLogEntry; time: string };

export interface UserRow {
  id: string;
  name: string;
  nickname: string | null;
  avatar_color: string | null;
  is_online: boolean;
  last_seen: string | null;
}

export function generateUUID(): string {
  if (typeof crypto !== "undefined" && crypto.randomUUID) return crypto.randomUUID();
  return "xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx".replace(/[xy]/g, (c) => {
    const r = (Math.random() * 16) | 0;
    const v = c === "x" ? r : (r & 0x3) | 0x8;
    return v.toString(16);
  });
}

function plural(n: number, unit: string): string {
  return `${n} ${unit}${n === 1 ? "" : "s"}`;
}

export function formatLastSeen(iso: string | null, now: number): string {
  if (!iso) return "Offline";
  const diff = Math.max(0, Math.floor((now - new Date(iso).getTime()) / 1000));
  if (diff < 60) return "Last seen just now";
  if (diff < 3600) return `Last seen ${plural(Math.floor(diff / 60), "minute")} ago`;
  if (diff < 86400) return `Last seen ${plural(Math.floor(diff / 3600), "hour")} ago`;
  return `Last seen ${plural(Math.floor(diff / 86400), "day")} ago`;
}

interface ChatState {
  myId: string;
  partner: UserRow | null;
  callLog: Record<string, CallLogEntry>;
  reconnecting: boolean;
  partnerTyping: boolean;
  isOnline: boolean;
  daysTogether: number;
  hasMoreMessages: boolean;
  isLoadingOlder: boolean;

  setMyId: (id: string) => void;
  setPartner: (partner: Partial<UserRow>) => void;
  setReconnecting: (reconnecting: boolean) => void;
  setPartnerTyping: (typing: boolean) => void;
  setIsOnline: (online: boolean) => void;
  setDaysTogether: (days: number) => void;
  loadOlderMessages: () => Promise<void>;

  addOrUpdateCallLog: (call: CallLogEntry) => void;
  addOrUpdateCallLogs: (calls: CallLogEntry[]) => void;

  getCallLogList: () => CallLogEntry[];
}

export const useChatStore = create<ChatState>((set, get) => ({
  myId: typeof window !== 'undefined' ? localStorage.getItem("user_id") ?? "" : "",
  partner: (() => {
    if (typeof window === "undefined") return null;
    const id = localStorage.getItem("partner_id");
    const name = localStorage.getItem("partner_name");
    const color = localStorage.getItem("partner_color");
    if (!id || !name) return null;
    return { id, name, nickname: name, avatar_color: color, is_online: false, last_seen: null };
  })(),
  callLog: {},
  reconnecting: false,
  partnerTyping: false,
  isOnline: typeof window !== 'undefined' ? navigator.onLine : true,
  daysTogether: 0,
  hasMoreMessages: true,
  isLoadingOlder: false,

  setMyId: (id) => set({ myId: id }),
  setPartner: (partnerInfo) => set((state) => ({
    partner: state.partner ? { ...state.partner, ...partnerInfo } : partnerInfo as UserRow
  })),
  setReconnecting: (reconnecting) => set({ reconnecting }),
  setPartnerTyping: (typing) => set({ partnerTyping: typing }),
  setIsOnline: (online) => set({ isOnline: online }),
  setDaysTogether: (days) => set({ daysTogether: days }),

  // Paging backwards is still a Supabase fetch, but it's background work:
  // results land in Dexie and the timeline re-renders from there.
  loadOlderMessages: async () => {
    const { isLoadingOlder, hasMoreMessages } = get();
    if (isLoadingOlder || !hasMoreMessages) return;
    // Never make the user wait on a request we know cannot succeed.
    if (typeof navigator !== "undefined" && !navigator.onLine) return;

    set({ isLoadingOlder: true });

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 15_000);
    try {
      const oldest = await getOldestSyncedLocalMessage(CONVERSATION_ID);
      if (!oldest) {
        // No server-confirmed row yet (brand-new device or every local row is
        // still queued). Do not permanently disable history pagination.
        return;
      }

      const { data, error } = await supabase
        .from("messages")
        .select("id, conversation_id, sender_id, content, type, status, created_at")
        .eq("conversation_id", CONVERSATION_ID)
        .lt("created_at", oldest.created_at)
        .order("created_at", { ascending: false })
        .limit(50)
        .abortSignal(controller.signal);

      if (error) {
        console.error("[chat] Failed to load older messages:", error.message);
        return;
      }

      const rows = (data ?? []) as unknown as SupabaseMessageRow[];
      await mergeRemoteMessages(rows);
      set({ hasMoreMessages: rows.length === 50 });
    } catch (error) {
      // Keep hasMoreMessages true: a timeout/tunnel is not \"no more history\".
      console.error("[chat] Older-message fetch failed:", error);
    } finally {
      clearTimeout(timer);
      set({ isLoadingOlder: false });
    }
  },

  addOrUpdateCallLog: (call) => set((state) => ({
    callLog: { ...state.callLog, [call.id]: call }
  })),

  addOrUpdateCallLogs: (calls) => set((state) => {
    const newCallLog = { ...state.callLog };
    for (const call of calls) newCallLog[call.id] = call;
    return { callLog: newCallLog };
  }),

  getCallLogList: () => Object.values(get().callLog).sort((a, b) => new Date(a.started_at).getTime() - new Date(b.started_at).getTime()),
}));
