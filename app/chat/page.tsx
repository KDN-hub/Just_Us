"use client";

import { useEffect, useRef, useState, useCallback, useMemo, useSyncExternalStore } from "react";
import { useRouter } from "next/navigation";
import { PhoneIncoming, PhoneOff, X, Video, ChevronLeft, ImagePlus, Pencil, Reply, Copy, Trash2, Pin } from "lucide-react";
import { m, AnimatePresence } from "framer-motion";
import MotionProvider from "@/components/MotionProvider";
import { supabase } from "@/lib/supabase";
import { callEngine } from "@/lib/callEngine";
import Avatar from "@/components/Avatar";
import dynamic from "next/dynamic";
import ChatHeader from "@/components/chat/ChatHeader";
import MessageList, { formatDateSeparator, MessageListHandle } from "@/components/chat/MessageList";
import ChatInput from "@/components/chat/ChatInput";
import Toast, { ToastMessage } from "@/components/chat/Toast";

const ChatSearch = dynamic(() => import("@/components/chat/ChatSearch"), { ssr: false });
const DeleteMessageModal = dynamic(() => import("@/components/chat/DeleteMessageModal"), { ssr: false });
const PinnedMessagesModal = dynamic(() => import("@/components/chat/PinnedMessagesModal"), { ssr: false });
const MessageInfoModal = dynamic(() => import("@/components/chat/MessageInfoModal"), { ssr: false });
import { useChatStore, generateUUID, TimelineItem, Message } from "@/hooks/useChatStore";
import { useShallow } from "zustand/react/shallow";
import { useChatRealtime } from "@/hooks/useChatRealtime";
import { useMessages } from "@/hooks/useMessages";
import { useSyncEngine } from "@/hooks/useSyncEngine";
import { getLatestEditContent, getLocalMessage } from "@/lib/db";
import { retryOutboxMessage, sendLocalMessage } from "@/lib/sync";
import { queueMediaMessage, retryMediaUpload } from "@/lib/mediaQueue";
import {
  getEmptyUploadSnapshot,
  getUploadSnapshot,
  subscribeUploads,
} from "@/lib/uploadProgress";
import { sendRealtimeBroadcast } from "@/lib/realtime";
import { toggleFavoriteSticker, fetchFavoriteStickers } from "@/lib/stickers";

const CONVERSATION_ID = "c0000000-0000-0000-0000-000000000003";

export default function Chat() {
  const router = useRouter();
  const bottomRef = useRef<HTMLDivElement>(null);
  const scrollContainerRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const prevCountRef = useRef(0);
  const isAtBottomRef = useRef(true);
  const [unreadNewCount, setUnreadNewCount] = useState(0);
  const [showFloatingDate, setShowFloatingDate] = useState(false);
  const [floatingDateText, setFloatingDateText] = useState("");
  const lastFloatingDateRef = useRef("");
  const floatingDateTimerRef = useRef<NodeJS.Timeout | null>(null);
  const rafIdRef = useRef<number | null>(null);
  // Keeps decorated message objects referentially stable across memo rebuilds
  // so memoized message rows only re-render when their own data changes.
  const decoratedCacheRef = useRef<Map<string, { src: Message; key: string; decorated: Message }>>(new Map());
  const pinsMapRef = useRef<Record<string, boolean>>({});
  // Imperative access to the virtualized message list (jump-to-message when
  // the target row isn't rendered in the current window).
  const messageListRef = useRef<MessageListHandle>(null);

  const {
    myId, partner, callLog, reconnecting,
    partnerTyping, isOnline, daysTogether
  } = useChatStore(useShallow((s) => ({
    myId: s.myId,
    partner: s.partner,
    callLog: s.callLog,
    reconnecting: s.reconnecting,
    partnerTyping: s.partnerTyping,
    isOnline: s.isOnline,
    daysTogether: s.daysTogether
  })));

  // ── Call engine binding ────────────────────────────────────────────────────
  // The engine is a route-independent singleton: it rings us here, survives
  // navigation between chat and /call, and reports a live call even when the
  // user has minimized it into the chat.
  // Seed the engine with trusted identity before its idle watch subscribes:
  // the same AuthGate-validated values the /call screen uses. Without this, a
  // fresh session would silently drop incoming offers, because presentIncoming
  // only accepts rings from the known partner id.
  useEffect(() => {
    callEngine.setIdentity(
      localStorage.getItem("user_id") ?? "",
      localStorage.getItem("partner_id") ?? "",
    );
  }, []);

  const callSnap = useSyncExternalStore(callEngine.subscribe, callEngine.getSnapshot, callEngine.getSnapshot);
  const incomingCall = callSnap.state === "incoming" ? callSnap : null;
  const liveCallMinimized =
    callSnap.callActive &&
    (callSnap.state === "accepting" || callSnap.state === "connecting" ||
     callSnap.state === "connected" || callSnap.state === "reconnecting");

  // Messages render from IndexedDB only — never from a network await.
  const { messages: localMessages, ready: messagesReady } = useMessages(CONVERSATION_ID);

  useChatRealtime();
  useSyncEngine(CONVERSATION_ID, myId);

  const [draft, setDraft] = useState("");
  const [editingMessage, setEditingMessage] = useState<string | null>(null);
  const [replyingTo, setReplyingTo] = useState<string | null>(null);
  const [showSearch, setShowSearch] = useState(false);
  const [infoMessageId, setInfoMessageId] = useState<string | null>(null);
  const [showPinnedModal, setShowPinnedModal] = useState(false);
  const [toasts, setToasts] = useState<ToastMessage[]>([]);
  const uploads = useSyncExternalStore(
    subscribeUploads,
    getUploadSnapshot,
    getEmptyUploadSnapshot,
  );
  const [selectionMode, setSelectionMode] = useState(false);
  const [selectedMessageIds, setSelectedMessageIds] = useState<string[]>([]);
  const [deletedForMe, setDeletedForMe] = useState<string[]>(() => {
    if (typeof window !== "undefined") {
      try {
        const uid = localStorage.getItem("user_id") || "";
        return JSON.parse(localStorage.getItem(`deleted_for_me_${uid}`) || "[]");
      } catch {}
    }
    return [];
  });
  const [deleteModalState, setDeleteModalState] = useState<{
    isOpen: boolean;
    messageId: string | null;
    isMultiple?: boolean;
    canDeleteForEveryone: boolean;
    count?: number;
  }>({
    isOpen: false,
    messageId: null,
    isMultiple: false,
    canDeleteForEveryone: false,
    count: 1,
  });

  const showToast = useCallback((text: string, type: "success" | "error" | "info" = "success") => {
    const id = generateUUID();
    setToasts((prev) => [...prev, { id, text, type }]);
    setTimeout(() => {
      setToasts((prev) => prev.filter((t) => t.id !== id));
    }, 2800);
  }, []);

  const removeToast = useCallback((id: string) => {
    setToasts((prev) => prev.filter((t) => t.id !== id));
  }, []);

  const [wallpaper, setWallpaper] = useState<string>("default");
  
  const [showWallpaperModal, setShowWallpaperModal] = useState(false);
  const [showCustomWallpaperPrompt, setShowCustomWallpaperPrompt] = useState(false);
  const [showUsernameModal, setShowUsernameModal] = useState(false);
  const [showMediaModal, setShowMediaModal] = useState(false);
  const [showAvatarModal, setShowAvatarModal] = useState(false);
  const [newUsername, setNewUsername] = useState("");

  const [myAvatarUrl, setMyAvatarUrl] = useState<string | null>(() => typeof window !== 'undefined' ? localStorage.getItem('my_avatar') : null);
  const [partnerAvatarUrl, setPartnerAvatarUrl] = useState<string | null>(() => typeof window !== 'undefined' ? localStorage.getItem('partner_avatar') : null);

  useEffect(() => {
    setWallpaper(localStorage.getItem('chat_wallpaper') || 'default');
    const handleStorageChange = () => {
      setMyAvatarUrl(localStorage.getItem('my_avatar'));
      setPartnerAvatarUrl(localStorage.getItem('partner_avatar'));
    };
    window.addEventListener("storage", handleStorageChange);
    return () => window.removeEventListener("storage", handleStorageChange);
  }, []);

  const handleWallpaperUpload = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = (event) => {
      const dataUrl = event.target?.result as string;
      setWallpaper(dataUrl);
      localStorage.setItem('chat_wallpaper', dataUrl);
      setShowWallpaperModal(false);
    };
    reader.readAsDataURL(file);
  };

  const handlePartnerAvatarUpload = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = (event) => {
      const dataUrl = event.target?.result as string;
      setPartnerAvatarUrl(dataUrl);
      localStorage.setItem('partner_avatar', dataUrl);
      window.dispatchEvent(new Event("storage"));
    };
    reader.readAsDataURL(file);
  };

  const typingTimeoutRef = useRef<NodeJS.Timeout | null>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const mediaRecorderRef = useRef<MediaRecorder | null>(null);
  const audioChunksRef = useRef<BlobPart[]>([]);

  const [isRecording, setIsRecording] = useState(false);
  const [recordingTime, setRecordingTime] = useState(0);
  const recordingIntervalRef = useRef<NodeJS.Timeout | null>(null);

  const [pendingMedia, setPendingMedia] = useState<{file: File | Blob, type: string, url: string} | null>(null);
  const [mediaCaption, setMediaCaption] = useState("");
  const [showEmojiPicker, setShowEmojiPicker] = useState(false);
  const [pickerTab, setPickerTab] = useState<'emoji' | 'sticker' | 'gif' | 'favorites'>('emoji');
  const [favorites, setFavorites] = useState<string[]>(() => {
    if (typeof window !== 'undefined') {
      return JSON.parse(localStorage.getItem('fav_media') || '[]');
    }
    return [];
  });
  const [favoriteStickerUrls, setFavoriteStickerUrls] = useState<string[]>([]);

  useEffect(() => {
    if (!myId) return;
    fetchFavoriteStickers(myId).then((favs) => {
      setFavoriteStickerUrls(favs.map((f) => f.url));
    });
  }, [myId]);

  const handleToggleFavoriteSticker = useCallback(async (url: string) => {
    const isNowFav = await toggleFavoriteSticker(myId, { id: "", url });
    setFavoriteStickerUrls((prev) =>
      isNowFav ? [url, ...prev.filter((u) => u !== url)] : prev.filter((u) => u !== url)
    );
    showToast(isNowFav ? "Added sticker to favorites ⭐" : "Removed sticker from favorites", "info");
  }, [myId, showToast]);

  const toggleFavorite = (url: string, e: React.MouseEvent) => {
    e.stopPropagation();
    setFavorites((prev: string[]) => {
      const next = prev.includes(url) ? prev.filter((u: string) => u !== url) : [...prev, url];
      localStorage.setItem('fav_media', JSON.stringify(next));
      return next;
    });
  };

  const handleSendDirectURL = async (url: string, type: string) => {
    try {
      setShowEmojiPicker(false);
      // Dexie first (instant bubble), Supabase in the background.
      await sendLocalMessage({
        id: generateUUID(),
        conversation_id: CONVERSATION_ID,
        sender_id: myId,
        body: url,
        type,
      });
    } catch (err) {
      console.error(err);
      showToast("Could not save this sticker on the device.", "error");
    }
  };

  const uploadMedia = async (file: File | Blob, type: string, caption?: string) => {
    try {
      // Persist the blob + optimistic bubble first; upload happens in the
      // background and survives refresh/close/network loss.
      await queueMediaMessage({
        file,
        type,
        caption,
        conversationId: CONVERSATION_ID,
        senderId: myId,
      });
    } catch (err) {
      console.error("[chat] media queue failed:", err);
      showToast(
        err instanceof Error ? err.message : "Could not queue this file.",
        "error",
      );
    }
  };

  const handleEditMedia = useCallback(async (rawUrl: string, rawType: string) => {
    try {
      showToast("Opening media editor...", "info");
      let cleanUrl = rawUrl;
      let existingCaption = "";
      if (cleanUrl.includes("|CAPTION:")) {
        const parts = cleanUrl.split("|CAPTION:");
        cleanUrl = parts[0];
        existingCaption = parts.slice(1).join("|CAPTION:");
      }
      cleanUrl = cleanUrl.replace("VIDEO_URL:", "").replace("AUDIO_URL:", "");

      const isVid = rawType === "video" || cleanUrl.endsWith(".mp4") || cleanUrl.endsWith(".webm");
      const targetType = isVid ? "video" : "image";
      const ext = cleanUrl.split('.').pop()?.split('?')[0] || (isVid ? 'mp4' : 'jpeg');

      let file: File | null = null;
      let objectUrl = cleanUrl;

      try {
        const response = await fetch(cleanUrl);
        if (response.ok) {
          const blob = await response.blob();
          file = new File([blob], `edit-media-${Date.now()}.${ext}`, {
            type: blob.type || (isVid ? 'video/mp4' : 'image/jpeg'),
          });
          objectUrl = URL.createObjectURL(file);
        }
      } catch (fetchErr) {
        console.warn("Direct blob fetch failed (possibly CORS), using direct URL fallback:", fetchErr);
      }

      if (!file) {
        file = new File([], `edit-media-${Date.now()}.${ext}`, {
          type: isVid ? 'video/mp4' : 'image/jpeg',
        });
      }

      setMediaCaption(existingCaption);
      setPendingMedia({
        file,
        type: targetType,
        url: objectUrl,
      });
    } catch (err) {
      console.error("Failed to load media for editing", err);
      showToast("Couldn't open media in editor", "error");
    }
  }, [showToast]);

  const handleFileUpload = (e: React.ChangeEvent<HTMLInputElement>) => {
    const fileList = e.target.files;
    if (!fileList || fileList.length === 0) return;
    
    if (fileList.length === 1) {
      const file = fileList[0];
      let type = 'file';
      if (file.type.startsWith('image/')) type = 'image';
      else if (file.type.startsWith('video/')) type = 'video';
      else if (file.type.startsWith('audio/')) type = 'audio';

      if (type === 'file' || type === 'audio') {
        uploadMedia(file, type);
      } else {
        setPendingMedia({ file, type, url: URL.createObjectURL(file) });
      }
    } else {
      // Multiple items selected -> Upload each item sequentially so they form a media deck in chat
      showToast(`Sending ${fileList.length} items as a deck...`, "info");
      const filesArr = Array.from(fileList);
      filesArr.forEach((file, idx) => {
        let type = 'file';
        if (file.type.startsWith('image/')) type = 'image';
        else if (file.type.startsWith('video/')) type = 'video';
        else if (file.type.startsWith('audio/')) type = 'audio';
        setTimeout(() => {
          uploadMedia(file, type);
        }, idx * 300);
      });
    }
    e.target.value = '';
  };

  const startRecording = async () => {
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      const mediaRecorder = new MediaRecorder(stream);
      mediaRecorderRef.current = mediaRecorder;
      audioChunksRef.current = [];
      
      mediaRecorder.ondataavailable = (e) => {
        if (e.data.size > 0) audioChunksRef.current.push(e.data);
      };
      
      mediaRecorder.onstop = () => {
        const audioBlob = new Blob(audioChunksRef.current, { type: 'audio/webm' });
        uploadMedia(audioBlob, 'audio');
        stream.getTracks().forEach(track => track.stop());
      };
      
      mediaRecorder.start();
      setIsRecording(true);
      setRecordingTime(0);
      recordingIntervalRef.current = setInterval(() => setRecordingTime(prev => prev + 1), 1000);
    } catch (err) {
      console.error('Error accessing microphone', err);
      alert('Could not access microphone.');
    }
  };

  const stopRecording = () => {
    mediaRecorderRef.current?.stop();
    setIsRecording(false);
    if (recordingIntervalRef.current) clearInterval(recordingIntervalRef.current);
  };

  useEffect(() => {
    const setupDone = localStorage.getItem("setup_complete");
    if (!myId || !setupDone) router.replace("/onboarding/welcome");
  }, [myId, router]);

  // Sorted oldest → newest already (Dexie compound index on [conversation_id+created_at]).
  const messageList = localMessages;

  const callLogList = useMemo(() => {
    return Object.values(callLog).sort((a, b) => new Date(a.started_at).getTime() - new Date(b.started_at).getTime());
  }, [callLog]);

  // Floating date pill: which day header sits at the top of the viewport right
  // now. With virtualization only a window of rows lives in the DOM — and the
  // window always covers the viewport edge, so binary-searching the rendered
  // rows (still sorted) finds the first message at the reading line.
  const updateVisibleDate = useCallback(() => {
    const el = scrollContainerRef.current;
    if (!el) return;

    const msgElements = Array.from(el.querySelectorAll<HTMLElement>("[data-msg-time]"));
    if (msgElements.length === 0) return;

    // Target vertical scroll offset inside container content
    const targetScrollY = el.scrollTop + 35;
    let activeTime: string | null = null;

    // Binary search for the first element whose bottom edge is >= targetScrollY.
    let low = 0;
    let high = msgElements.length - 1;
    let foundIndex = -1;
    const containerTop = el.getBoundingClientRect().top;

    while (low <= high) {
      const mid = (low + high) >> 1;
      const msgEl = msgElements[mid];
      const bottom = msgEl.getBoundingClientRect().bottom - containerTop + el.scrollTop;

      if (bottom >= targetScrollY) {
        foundIndex = mid;
        high = mid - 1; // look for earlier matching message
      } else {
        low = mid + 1;
      }
    }

    if (foundIndex !== -1) {
      activeTime = msgElements[foundIndex].getAttribute("data-msg-time");
    } else {
      activeTime = msgElements[msgElements.length - 1].getAttribute("data-msg-time");
    }

    if (activeTime) {
      const formatted = formatDateSeparator(activeTime);
      if (formatted !== null && formatted !== lastFloatingDateRef.current) {
        lastFloatingDateRef.current = formatted;
        setFloatingDateText(formatted);
      }
    }
  }, []);

  // The virtual list pipes its scroll events here (passive listener). Keeps the
  // at-bottom flag, the unread pill and the floating date indicator honest.
  const handleScrollContainer = useCallback(() => {
    const el = scrollContainerRef.current;
    if (!el) return;

    const distanceFromBottom = el.scrollHeight - el.scrollTop - el.clientHeight;
    const atBottom = distanceFromBottom < 100;
    isAtBottomRef.current = atBottom;
    if (atBottom) {
      setUnreadNewCount(0);
    }

    // Trigger WhatsApp-style floating date indicator on scroll
    setShowFloatingDate(true);
    if (floatingDateTimerRef.current) {
      clearTimeout(floatingDateTimerRef.current);
    }
    floatingDateTimerRef.current = setTimeout(() => {
      setShowFloatingDate(false);
    }, 1800);

    if (rafIdRef.current) cancelAnimationFrame(rafIdRef.current);
    rafIdRef.current = requestAnimationFrame(() => {
      updateVisibleDate();
    });
  }, [updateVisibleDate]);

  // Virtuoso reached the start of the loaded window — pull the next older batch.
  // (The store guards re-entry; the list keeps the viewport pinned on prepend.)
  const handleStartReached = useCallback(() => {
    const state = useChatStore.getState();
    if (state.hasMoreMessages && !state.isLoadingOlder) {
      void state.loadOlderMessages();
    }
  }, []);

  const scrollToBottom = useCallback(() => {
    bottomRef.current?.scrollIntoView({ behavior: "smooth", block: "end" });
    setUnreadNewCount(0);
    isAtBottomRef.current = true;
  }, []);

  useEffect(() => {
    const count = messageList.length + callLogList.length;
    if (count === 0 && !partnerTyping) return;

    const isInitial = prevCountRef.current === 0;
    const latestMsg = messageList[messageList.length - 1];
    const isMine = latestMsg?.sender_id === myId;

    if (isInitial || isMine || isAtBottomRef.current) {
      bottomRef.current?.scrollIntoView({
        behavior: isInitial ? "auto" : "smooth",
        block: "end",
      });
      setUnreadNewCount(0);
    } else if (count > prevCountRef.current && !isMine) {
      setUnreadNewCount(prev => prev + 1);
    }
    prevCountRef.current = count;
  }, [messageList.length, callLogList.length, partnerTyping, myId]);

  useEffect(() => {
    return () => {
      if (typingTimeoutRef.current) clearTimeout(typingTimeoutRef.current);
      if (floatingDateTimerRef.current) clearTimeout(floatingDateTimerRef.current);
      if (rafIdRef.current) cancelAnimationFrame(rafIdRef.current);
      sendRealtimeBroadcast("typing", { userId: myId, isTyping: false });
    };
  }, [myId]);

  // (Pending sends are retried by the sync engine: online event, app open,
  // and — from Phase 2 on — the outbox queue with backoff.)

  const handleSend = useCallback((overrideText?: string | React.MouseEvent | React.KeyboardEvent) => {
    const rawText = (typeof overrideText === 'string' ? overrideText : draft).trim();
    if (!rawText) return;

    if (typeof overrideText !== 'string') setDraft('');

    let text = rawText;
    if (editingMessage) {
      text = `EDIT:${editingMessage}:${rawText}`;
      setEditingMessage(null);
    } else if (replyingTo) {
      text = `REPLY:${replyingTo}:${rawText}`;
      setReplyingTo(null);
    }

    // Local write is what makes the bubble appear; the network push happens behind it.
    const previousEditing = editingMessage;
    const previousReplying = replyingTo;
    void sendLocalMessage({
      id: generateUUID(),
      conversation_id: CONVERSATION_ID,
      sender_id: myId,
      body: text,
      type: 'text',
    }).catch((error) => {
      // Dexie refused the write (quota/private mode): keep the user's words
      // instead of clearing the composer and silently losing the message.
      console.error("[chat] local save failed:", error);
      setDraft((current) => current || rawText);
      if (previousEditing) setEditingMessage((current) => current ?? previousEditing);
      if (previousReplying) setReplyingTo((current) => current ?? previousReplying);
      showToast("Could not save this message on the device. Free some storage and retry.", "error");
    });
    inputRef.current?.focus();

    if (typingTimeoutRef.current) {
      clearTimeout(typingTimeoutRef.current);
      // @ts-ignore
      typingTimeoutRef.current = null;
    }
    sendRealtimeBroadcast("typing", { userId: myId, isTyping: false });
  }, [draft, myId, editingMessage, replyingTo, showToast]);

  // Tap-to-retry on a failed message: media goes back to the upload queue,
  // text goes back to the outbox.
  const handleRetrySend = useCallback((messageId: string) => {
    void (async () => {
      try {
        if (await retryMediaUpload(messageId)) return;
        await retryOutboxMessage(messageId, CONVERSATION_ID, myId);
      } catch (error) {
        console.error("[chat] retry failed:", error);
        showToast("Could not retry. Check your connection and try again.", "error");
      }
    })();
  }, [myId, showToast]);

  const handleNudge = () => {
    // Still queue the message while offline; only the live toast needs a socket.
    sendRealtimeBroadcast("nudge", {
      userId: myId,
      userName: typeof window !== 'undefined' ? localStorage.getItem('user_name') || 'Your partner' : 'Your partner',
    });

    void sendLocalMessage({
      id: generateUUID(),
      conversation_id: CONVERSATION_ID,
      sender_id: myId,
      body: "NUDGE_PING_💖",
      type: 'text',
    }).catch((error) => {
      console.error("[chat] nudge save failed:", error);
      showToast("Could not save the nudge on this device.", "error");
    });
    bottomRef.current?.scrollIntoView({ behavior: "smooth" });
  };

  const handleAcceptCall = useCallback(() => {
    // The engine already holds the ringing offer — it applies it and answers
    // as soon as media acquisition finishes. The /call page binds to it.
    void callEngine.acceptIncoming();
    router.push("/call");
  }, [router]);

  const handleDeclineCall = useCallback(() => {
    // declineIncoming() broadcasts declined to the caller on the engine's
    // private signaling topic (legacy-free: no more sessionStorage handoff).
    callEngine.declineIncoming();
  }, []);

  const scrollToAndHighlightMessage = useCallback((msgId: string) => {
    setShowSearch(false);

    const highlight = (el: HTMLElement) => {
      el.scrollIntoView({ behavior: 'smooth', block: 'center' });
      el.classList.add('ring-2', 'ring-[var(--gold)]', 'bg-white/20', '');
      setTimeout(() => el.classList.remove('ring-2', 'ring-[var(--gold)]', 'bg-white/20', ''), 2500);
    };

    setTimeout(() => {
      const existing = document.getElementById(`msg-${msgId}`);
      if (existing) {
        highlight(existing);
        return;
      }

      // The row is virtualized out of the window — ask the list to bring it in,
      // then poll briefly until the DOM node mounts (it appears mid-scroll).
      const found = messageListRef.current?.scrollToMessageId(msgId) ?? false;
      if (!found) {
        showToast("Original message is older and not loaded in current view", "info");
        return;
      }

      let tries = 0;
      const poll = () => {
        const el = document.getElementById(`msg-${msgId}`);
        if (el) {
          highlight(el);
          return;
        }
        if (tries++ < 14) setTimeout(poll, 120);
      };
      setTimeout(poll, 120);
    }, 100);
  }, [showToast]);

  const handleSearchResultClick = useCallback((msgId: string) => {
    scrollToAndHighlightMessage(msgId);
  }, [scrollToAndHighlightMessage]);

  const handlePin = useCallback((messageId: string, isCurrentlyPinned: boolean) => {
    const action = isCurrentlyPinned ? 'UNPIN' : 'PIN';
    void sendLocalMessage({
      id: generateUUID(),
      conversation_id: CONVERSATION_ID,
      sender_id: myId,
      body: `${action}:${messageId}`,
      type: 'text',
    });
    showToast(isCurrentlyPinned ? "Message unpinned" : "Message pinned 📌", "success");
  }, [myId, showToast]);

  const handleForward = useCallback((content: string) => {
    if (navigator.share) {
      navigator.share({ text: content, title: "Shared from Just Us" }).catch(() => {});
    } else {
      navigator.clipboard.writeText(content)
        .then(() => showToast("✓ Message copied to share", "success"))
        .catch(() => showToast("Couldn't share message", "error"));
    }
  }, [showToast]);

  const handleCopy = useCallback((content: string) => {
    navigator.clipboard.writeText(content)
      .then(() => showToast("✓ Message copied", "success"))
      .catch(() => showToast("Couldn't copy message", "error"));
  }, [showToast]);

  const handleInfo = useCallback((messageId: string) => {
    setInfoMessageId(messageId);
  }, []);
  
  const handleReply = useCallback((messageId: string) => {
    setReplyingTo(messageId);
    setEditingMessage(null);
    inputRef.current?.focus();
  }, []);

  const handleEdit = useCallback(async (messageId: string) => {
    const msg = await getLocalMessage(messageId);
    if (msg && msg.type === 'text') {
      let content = msg.body;
      if (content.startsWith('REPLY:')) content = content.split(':').slice(2).join(':');

      const latestEdit = await getLatestEditContent(CONVERSATION_ID, messageId);
      if (latestEdit !== null) {
         content = latestEdit;
      }

      setDraft(content);
      setEditingMessage(messageId);
      setReplyingTo(null);
      inputRef.current?.focus();
    }
  }, []);

  const handleDeleteClick = useCallback(async (messageId: string) => {
    const msg = await getLocalMessage(messageId);
    const isMine = msg?.sender_id === myId;
    setDeleteModalState({
      isOpen: true,
      messageId,
      isMultiple: false,
      canDeleteForEveryone: isMine,
      count: 1,
    });
  }, [myId]);

  const handleDeleteForMe = useCallback((ids: string[]) => {
    setDeletedForMe(prev => {
      const next = Array.from(new Set([...prev, ...ids]));
      if (typeof window !== "undefined") {
        localStorage.setItem(`deleted_for_me_${myId}`, JSON.stringify(next));
      }
      return next;
    });
    showToast(ids.length > 1 ? `${ids.length} messages deleted for you` : "Message deleted for you", "info");
  }, [myId, showToast]);

  const handleDeleteForEveryone = useCallback((messageId: string) => {
    void sendLocalMessage({
      id: generateUUID(),
      conversation_id: CONVERSATION_ID,
      sender_id: myId,
      body: `DELETE:${messageId}`,
      type: 'text',
    });

    showToast("Message deleted for everyone", "success");
  }, [myId, showToast]);

  const handleSelectMessage = useCallback((id: string) => {
    setSelectionMode(true);
    setSelectedMessageIds([id]);
  }, []);

  const handleToggleSelect = useCallback((id: string) => {
    setSelectedMessageIds(prev => {
      if (prev.includes(id)) {
        const next = prev.filter(x => x !== id);
        if (next.length === 0) setSelectionMode(false);
        return next;
      }
      return [...prev, id];
    });
  }, []);

  const handleCancelSelection = useCallback(() => {
    setSelectionMode(false);
    setSelectedMessageIds([]);
  }, []);

  const handleReaction = useCallback((messageId: string, emoji: string) => {
    void sendLocalMessage({
      id: generateUUID(),
      conversation_id: CONVERSATION_ID,
      sender_id: myId,
      body: `REACTION:${messageId}:${emoji}`,
      type: 'text',
    });
  }, [myId]);

  const { realMessages, pinnedMessages, timeline, pinsMap, getMessageSnippet } = useMemo(() => {
  let _realMessages: Message[] = [];
  const reactionsMap: Record<string, Record<string, string>> = {};
  const editsMap: Record<string, string> = {};
  const repliesMap: Record<string, string> = {}; // newMsgId -> originalMsgId
  const replyTextsMap: Record<string, string> = {}; // newMsgId -> cleanReplyContent
  const pinsMap: Record<string, boolean> = {};
  const deletedEveryoneIds = new Set<string>();

  const msgMap = new Map(messageList.map(m => [m.id, m]));

  const getMessageSnippet = (msg?: Message): string | undefined => {
    if (!msg) return undefined;
    if (msg.is_deleted || deletedEveryoneIds.has(msg.id)) return 'This message was deleted';
    if (msg.type === 'sticker') return '👾 Sticker';
    if (msg.type === 'image_group') return '📷 Photos';
    if (msg.type === 'image') {
      if (msg.content.includes('|CAPTION:')) {
        return `📷 ${msg.content.split('|CAPTION:')[1]}`;
      }
      return '📷 Photo';
    }
    if (msg.type === 'video') return '🎥 Video';
    if (msg.type === 'text') {
      if (msg.content.startsWith('STICKER:')) return '👾 Sticker';
      if (msg.content.startsWith('AUDIO_URL:')) return '🎵 Voice note';
      if (msg.content.startsWith('VIDEO_URL:')) {
        if (msg.content.includes('|CAPTION:')) {
          return `🎥 ${msg.content.split('|CAPTION:')[1]}`;
        }
        return '🎥 Video';
      }
      if (msg.content.startsWith('FILE_URL:')) {
        const parts = msg.content.replace('FILE_URL:', '').split('|');
        return `📄 ${parts[1] || 'Document'}`;
      }
      if (msg.content === 'NUDGE_PING_💖') return '💖 Nudge';
      if (msg.content.startsWith('REPLY:')) {
        const parts = msg.content.split(':');
        return parts.slice(2).join(':');
      }
      if (editsMap[msg.id]) return editsMap[msg.id];
      return msg.content;
    }
    return msg.content;
  };

  for (const m of messageList) {
    if (m.type === 'text' && m.content.startsWith('REACTION:')) {
      const parts = m.content.split(':');
      if (parts.length >= 3) {
        const targetId = parts[1];
        const emoji = parts.slice(2).join(':'); 
        if (!reactionsMap[targetId]) reactionsMap[targetId] = {};
        if (emoji === 'NONE') delete reactionsMap[targetId][m.sender_id];
        else reactionsMap[targetId][m.sender_id] = emoji;
      }
      continue;
    }
    
    if (m.type === 'text' && m.content.startsWith('DELETE:')) {
      const targetId = m.content.split(':')[1];
      if (targetId) deletedEveryoneIds.add(targetId);
      continue;
    }
    
    if (m.type === 'text' && (m.content.startsWith('PIN:') || m.content.startsWith('UNPIN:'))) {
      const parts = m.content.split(':');
      if (parts.length >= 2) {
         const targetId = parts[1];
         pinsMap[targetId] = m.content.startsWith('PIN:');
      }
      continue;
    }

    if (m.type === 'text' && m.content.startsWith('EDIT:')) {
      const parts = m.content.split(':');
      if (parts.length >= 3) {
        const targetId = parts[1];
        const newText = parts.slice(2).join(':');
        editsMap[targetId] = newText;
      }
      continue;
    }
    
    if (m.type === 'text' && m.content.startsWith('REPLY:')) {
      const parts = m.content.split(':');
      if (parts.length >= 3) {
        const targetId = parts[1];
        repliesMap[m.id] = targetId;
        replyTextsMap[m.id] = parts.slice(2).join(':');
      }
    }
    
    // Filter out messages deleted for me
    if (deletedForMe.includes(m.id)) {
      continue;
    }

    _realMessages.push(m);
  }

  const cache = decoratedCacheRef.current;
  const currentIds = new Set<string>();
  _realMessages = _realMessages.map(m => {
    const reactions = reactionsMap[m.id] || {};
    const isDeleted = deletedEveryoneIds.has(m.id);
    const replyTargetId = repliesMap[m.id] || m.reply_to;
    const originalMsg = replyTargetId ? msgMap.get(replyTargetId) : undefined;
    const baseContent = replyTextsMap[m.id] || m.content;
    const content = isDeleted ? 'This message was deleted' : (editsMap[m.id] || baseContent);
    const is_edited = !isDeleted && !!editsMap[m.id];
    const reply_to_text = originalMsg ? getMessageSnippet(originalMsg) : undefined;
    const reply_to_sender_id = originalMsg?.sender_id;
    const is_pinned = !isDeleted && (pinsMap[m.id] || false);

    currentIds.add(m.id);
    const decorationKey = `${isDeleted ? 1 : 0}|${is_edited ? 1 : 0}|${is_pinned ? 1 : 0}|${replyTargetId ?? ''}|${reply_to_sender_id ?? ''}|${reply_to_text ?? ''}|${content}|${JSON.stringify(reactions)}`;
    const cached = cache.get(m.id);
    if (cached && cached.src === m && cached.key === decorationKey) return cached.decorated;

    const decorated: Message = {
       ...m,
       reactions,
       content,
       is_edited,
       is_deleted: isDeleted,
       reply_to: replyTargetId,
       reply_to_text,
       reply_to_sender_id,
       is_pinned,
    };
    cache.set(m.id, { src: m, key: decorationKey, decorated });
    return decorated;
  });

  if (cache.size > currentIds.size) {
    for (const id of Array.from(cache.keys())) {
      if (!currentIds.has(id)) cache.delete(id);
    }
  }

  const _pinnedMessages = _realMessages.filter(m => m.is_pinned && !m.is_deleted);

  const _timeline: TimelineItem[] = [
    ..._realMessages.map((m) => ({ kind: "message" as const, data: m, time: m.created_at })),
    ...callLogList
      .filter((c) => c.status !== null)
      .map((c) => ({ kind: "call" as const, data: c, time: c.started_at })),
  ].sort((a, b) => {
    // Pending messages belong where they were written, not glued to the bottom.
    // A message queued offline at 14:02 should stay between 14:01 and 14:03
    // while its retry is in flight.
    const ta = new Date(a.time).getTime();
    const tb = new Date(b.time).getTime();
    if (ta !== tb) return ta - tb;
    const ida = a.kind === "message" ? a.data.id : `call-${a.data.id}`;
    const idb = b.kind === "message" ? b.data.id : `call-${b.data.id}`;
    return ida.localeCompare(idb);
  });

    return { realMessages: _realMessages, pinnedMessages: _pinnedMessages, timeline: _timeline, pinsMap, getMessageSnippet };
  }, [messageList, deletedForMe, callLogList]);

  useEffect(() => { pinsMapRef.current = pinsMap; }, [pinsMap]);

  const realMessagesRef = useRef(realMessages);
  useEffect(() => { realMessagesRef.current = realMessages; }, [realMessages]);

  const handlePinToggle = useCallback((id: string) => {
    handlePin(id, !!pinsMapRef.current[id]);
  }, [handlePin]);

  const handleCopySelected = useCallback(() => {
    const selectedMsgs = realMessagesRef.current
      .filter(m => selectedMessageIds.includes(m.id))
      .sort((a, b) => new Date(a.created_at).getTime() - new Date(b.created_at).getTime());

    const text = selectedMsgs.map(m => (m.type === 'sticker' || (typeof m.content === 'string' && m.content.startsWith('STICKER:'))) ? '[Sticker]' : m.type === 'image' ? '[Photo]' : m.type === 'audio' ? '[Voice note]' : m.type === 'video' ? '[Video]' : m.content).join("\n\n");
    navigator.clipboard.writeText(text)
      .then(() => showToast(`✓ ${selectedMessageIds.length} messages copied`, "success"))
      .catch(() => showToast("Couldn't copy messages", "error"));
    handleCancelSelection();
  }, [selectedMessageIds, showToast, handleCancelSelection]);

  const handleShareSelected = useCallback(() => {
    const selectedMsgs = realMessagesRef.current
      .filter(m => selectedMessageIds.includes(m.id))
      .sort((a, b) => new Date(a.created_at).getTime() - new Date(b.created_at).getTime());

    const text = selectedMsgs.map(m => (m.type === 'sticker' || (typeof m.content === 'string' && m.content.startsWith('STICKER:'))) ? '[Sticker]' : m.type === 'image' ? '[Photo]' : m.type === 'audio' ? '[Voice note]' : m.type === 'video' ? '[Video]' : m.content).join("\n\n");
    if (navigator.share) {
      navigator.share({ text, title: "Shared from Just Us" }).catch(() => {});
    } else {
      navigator.clipboard.writeText(text)
        .then(() => showToast(`✓ Messages copied to share`, "success"))
        .catch(() => showToast("Couldn't share messages", "error"));
    }
    handleCancelSelection();
  }, [selectedMessageIds, showToast, handleCancelSelection]);

  const handleDeleteSelected = useCallback(() => {
    const selectedMsgs = realMessagesRef.current.filter(m => selectedMessageIds.includes(m.id));
    const allMine = selectedMsgs.length > 0 && selectedMsgs.every(m => m.sender_id === myId);
    setDeleteModalState({
      isOpen: true,
      messageId: null,
      isMultiple: true,
      canDeleteForEveryone: allMine,
      count: selectedMessageIds.length,
    });
  }, [selectedMessageIds, myId]);

  const confirmDeleteForMe = () => {
    if (deleteModalState.isMultiple) {
      handleDeleteForMe(selectedMessageIds);
      handleCancelSelection();
    } else if (deleteModalState.messageId) {
      handleDeleteForMe([deleteModalState.messageId]);
    }
  };

  const confirmDeleteForEveryone = () => {
    if (deleteModalState.isMultiple) {
      selectedMessageIds.forEach(id => handleDeleteForEveryone(id));
      handleCancelSelection();
    } else if (deleteModalState.messageId) {
      handleDeleteForEveryone(deleteModalState.messageId);
    }
  };

  const partnerDisplay = partner?.nickname ?? partner?.name ?? "…";
  const partnerInitial = partnerDisplay[0]?.toUpperCase() ?? "?";
  const partnerColor   = "var(--wine)";

  const handleOpenWallpaper = useCallback(() => setShowWallpaperModal(true), []);
  const handleOpenUsername = useCallback(() => {
    setNewUsername(partnerDisplay);
    setShowUsernameModal(true);
  }, [partnerDisplay]);
  const handleOpenMedia = useCallback(() => setShowMediaModal(true), []);
  const handleOpenAvatarUpload = useCallback(() => setShowAvatarModal(true), []);
  const handleOpenSearch = useCallback(() => setShowSearch(true), []);
  const handleOpenPinned = useCallback(() => setShowPinnedModal(true), []);

  return (
    <MotionProvider>
    <m.main 
      initial={{ opacity: 0, y: 8 }}
      animate={{ opacity: 1, y: 0 }}
      exit={{ opacity: 0, y: -8 }}
      transition={{ type: "spring", stiffness: 300, damping: 30 }}
      className="shell-h mx-auto flex w-full max-w-md flex-col font-sans relative overflow-hidden"
      style={{
        // "default" wallpaper = no paint of its own: the root layout's fixed
        // .gradient-backdrop fills the page behind (correct on wide devices).
        background: wallpaper === "default" ? "transparent" : "#000"
      }}
    >
      {wallpaper !== 'default' && wallpaper !== 'black' && (
        <div className="absolute inset-0 z-0 opacity-75 pointer-events-none bg-cover bg-center" style={{ backgroundImage: `url('${wallpaper}')` }} />
      )}

      {incomingCall && (
        <div className="absolute inset-x-0 top-0 z-50 mx-auto max-w-md">
          <div className="m-3 flex items-center gap-3.5 rounded-[16px] border border-white/10 bg-[#18181A]/90 px-4 py-4 shadow-xl backdrop-blur-md">
            <Avatar initial={partnerInitial} color={partnerColor} size={46} />
            <div className="flex-1">
              <p className="text-[15px] font-semibold text-[var(--cream)]">
                {partnerDisplay}
              </p>
              <p className="text-[13px] text-[var(--muted)]">
                Incoming {incomingCall.callType} call…
              </p>
            </div>
            <button
              onClick={handleDeclineCall}
              aria-label="Decline"
              className="flex h-11 w-11 items-center justify-center rounded-full bg-red-700/80 text-white"
            >
              <PhoneOff className="h-5 w-5" strokeWidth={2} />
            </button>
            <button
              onClick={handleAcceptCall}
              aria-label="Accept"
              className="flex h-11 w-11 items-center justify-center rounded-full bg-[#4C7A5B] text-white"
            >
              <PhoneIncoming className="h-5 w-5" strokeWidth={2} />
            </button>
          </div>
        </div>
      )}

      {liveCallMinimized && (
        <button
          type="button"
          onClick={() => router.push("/call")}
          className="mx-3 mt-2 flex shrink-0 items-center gap-3 rounded-2xl border border-white/10 bg-[#18181A]/90 px-4 py-2.5 shadow-lg backdrop-blur-md active:scale-[0.98] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--gold)]"
        >
          <span className="relative flex h-2.5 w-2.5 shrink-0">
            <span className="absolute inline-flex h-full w-full animate-ping rounded-full bg-[#5BD05F] opacity-75" />
            <span className="relative inline-flex h-2.5 w-2.5 rounded-full bg-[#5BD05F]" />
          </span>
          <span className="min-w-0 flex-1 text-left">
            <span className="block truncate text-[13px] font-semibold text-[var(--cream)]">{partnerDisplay}</span>
            <span className="block truncate text-[11px] text-[var(--muted)]">
              {callSnap.state === "connected"
                ? "On call — tap to return"
                : callSnap.state === "reconnecting"
                ? "Reconnecting to the call — tap to return"
                : "Connecting…"}
            </span>
          </span>
          <PhoneIncoming className="h-4 w-4 shrink-0 text-[#5BD05F]" />
        </button>
      )}

      {!isOnline && (
        <div className="flex shrink-0 items-center justify-center gap-2 bg-[#5C4A10] px-4 py-2">
          <span className="h-2 w-2 animate-pulse rounded-full bg-[#F5C842]" />
          <span className="text-[13px] font-medium text-[#F5C842]">Waiting for network…</span>
        </div>
      )}

      {uploads.length > 0 && (
        <div className="pointer-events-none fixed inset-x-0 bottom-24 z-[110] flex flex-col items-center gap-2 px-4">
          {uploads.slice(0, 2).map((upload) => {
            const isFailed = upload.state === "failed";
            return (
              <button
                key={upload.id}
                type="button"
                onClick={() => {
                  if (isFailed) {
                    void retryMediaUpload(upload.id).catch((error) => {
                      console.error("[chat] media retry failed:", error);
                      showToast("Could not retry this upload.", "error");
                    });
                  }
                }}
                className={`pointer-events-auto flex max-w-[min(420px,calc(100vw-32px))] items-center gap-2.5 rounded-full border px-4 py-2.5 text-left text-[12px] shadow-lg backdrop-blur-xl active:scale-[0.99] ${
                  isFailed
                    ? "border-[#E06A6A]/50 bg-[#3A1A1A]/90 text-white"
                    : "border-white/10 bg-[#18181A]/90 text-white/85"
                }`}
                aria-label={isFailed ? "Retry media upload" : "Media upload in progress"}
                title={upload.error ?? undefined}
              >
                <span
                  className={`h-2 w-2 shrink-0 rounded-full ${
                    isFailed ? "bg-[#E06A6A]" : "animate-pulse bg-[var(--gold)]"
                  }`}
                />
                <span className="min-w-0 flex-1 truncate">
                  {isFailed
                    ? "Upload failed — tap to retry"
                    : upload.state === "queued"
                      ? `Queued: ${upload.name}`
                      : `Uploading ${upload.name}`}
                </span>
                {upload.state === "uploading" && upload.percent !== null && (
                  <span className="shrink-0 tabular-nums text-white/55">{upload.percent}%</span>
                )}
              </button>
            );
          })}
        </div>
      )}

      <Toast toasts={toasts} onDismiss={removeToast} />

      <DeleteMessageModal
        isOpen={deleteModalState.isOpen}
        onClose={() => setDeleteModalState(prev => ({ ...prev, isOpen: false }))}
        canDeleteForEveryone={deleteModalState.canDeleteForEveryone}
        onDeleteForMe={confirmDeleteForMe}
        onDeleteForEveryone={confirmDeleteForEveryone}
        count={deleteModalState.count}
      />

      <PinnedMessagesModal
        isOpen={showPinnedModal}
        onClose={() => setShowPinnedModal(false)}
        pinnedMessages={pinnedMessages}
        myId={myId}
        partnerName={partnerDisplay}
        onNavigateToMessage={scrollToAndHighlightMessage}
        onUnpin={(id) => handlePin(id, true)}
      />

      <MessageInfoModal
        isOpen={!!infoMessageId}
        onClose={() => setInfoMessageId(null)}
        message={realMessages.find(m => m.id === infoMessageId) || null}
        myId={myId}
        partnerName={partnerDisplay}
      />

      {showSearch && (
        <ChatSearch
          onClose={() => setShowSearch(false)}
          conversationId={CONVERSATION_ID}
          onResultClick={handleSearchResultClick}
          myId={myId}
        />
      )}

      <ChatHeader
        partnerInitial={partnerInitial}
        partnerColor={partnerColor}
        partnerDisplay={partnerDisplay}
        daysTogether={daysTogether}
        isOnline={isOnline}
        reconnecting={reconnecting}
        partnerIsOnline={partner?.is_online ?? false}
        partnerLastSeen={partner?.last_seen ?? null}
        callInProgress={callSnap.callActive}
        onOpenWallpaper={handleOpenWallpaper}
        onOpenUsername={handleOpenUsername}
        onOpenMedia={handleOpenMedia}
        partnerAvatarUrl={partnerAvatarUrl}
        onOpenAvatarUpload={handleOpenAvatarUpload}
        onSearchClick={handleOpenSearch}
        onOpenPinned={handleOpenPinned}
        pinnedCount={pinnedMessages.length}
        selectionMode={selectionMode}
        selectedCount={selectedMessageIds.length}
        onCancelSelection={handleCancelSelection}
        onCopySelected={handleCopySelected}
        onShareSelected={handleShareSelected}
        onDeleteSelected={handleDeleteSelected}
      />

      {pinnedMessages.length > 0 && !selectionMode && (
        <div 
          onClick={() => {
            const latestPinned = pinnedMessages[pinnedMessages.length - 1];
            if (latestPinned) scrollToAndHighlightMessage(latestPinned.id);
          }}
          className="mx-4 mt-2 px-3.5 py-2 bg-[#18181A]/90 border border-[var(--gold)]/30 rounded-2xl flex items-center justify-between gap-2 cursor-pointer hover:bg-white/5 shadow-lg z-20 shrink-0"
        >
          <div className="flex items-center gap-2.5 min-w-0">
            <Pin className="w-4 h-4 text-[var(--gold)] shrink-0" />
            <div className="flex flex-col min-w-0">
              <span className="text-[11px] font-semibold text-[var(--gold)]">Pinned Message</span>
              <span className="text-[13px] text-white/90 truncate">
                {pinnedMessages[pinnedMessages.length - 1].type === 'image' ? '📷 Photo' : pinnedMessages[pinnedMessages.length - 1].type === 'audio' ? '🎵 Voice note' : pinnedMessages[pinnedMessages.length - 1].type === 'video' ? '🎥 Video' : pinnedMessages[pinnedMessages.length - 1].content}
              </span>
            </div>
          </div>
          <button 
            onClick={(e) => {
              e.stopPropagation();
              setShowPinnedModal(true);
            }}
            className="text-[11px] font-medium text-white/50 hover:text-white shrink-0 px-2.5 py-1 rounded-full bg-white/5 border border-white/10"
          >
            {pinnedMessages.length > 1 ? `All (${pinnedMessages.length})` : "View"}
          </button>
        </div>
      )}

      <div className="relative flex-1 min-h-0 flex flex-col">
        {/* WhatsApp-Style Floating Date Indicator */}
        <AnimatePresence>
          {showFloatingDate && floatingDateText && (
            <m.div
              initial={{ opacity: 0, y: -6, scale: 0.95 }}
              animate={{ opacity: 1, y: 0, scale: 1 }}
              exit={{ opacity: 0, y: -6, scale: 0.95 }}
              transition={{ duration: 0.2, ease: "easeOut" }}
              className="absolute top-2 inset-x-0 z-30 flex justify-center pointer-events-none select-none"
            >
              <m.span 
                key={floatingDateText}
                initial={{ opacity: 0.7 }}
                animate={{ opacity: 1 }}
                transition={{ duration: 0.15 }}
                className="bg-[#18181A]/90 backdrop-blur-md border border-white/10 text-white/85 text-[11px] font-semibold px-3 py-1 rounded-full uppercase tracking-wider shadow-lg"
              >
                {floatingDateText}
              </m.span>
            </m.div>
          )}
        </AnimatePresence>

        <MessageList
          ref={messageListRef}
          timeline={timeline}
          myId={myId}
          showEmptyState={messagesReady}
          loading={!messagesReady}
          partnerName={partnerDisplay}
          handleReaction={handleReaction}
          onReply={handleReply}
          onEdit={handleEdit}
          onDelete={handleDeleteClick}
          onCopy={handleCopy}
          onQuoteClick={scrollToAndHighlightMessage}
          onRetry={handleRetrySend}
          onPin={handlePinToggle}
          onForward={handleForward}
          onInfo={handleInfo}
          onSelect={handleSelectMessage}
          selectionMode={selectionMode}
          selectedMessageIds={selectedMessageIds}
          onToggleSelect={handleToggleSelect}
          partnerTyping={partnerTyping}
          bottomRef={bottomRef}
          partnerInitial={partnerInitial}
          partnerColor={partnerColor}
          myAvatarUrl={myAvatarUrl}
          partnerAvatarUrl={partnerAvatarUrl}
          scrollContainerRef={scrollContainerRef}
          onScrollContainer={handleScrollContainer}
          onStartReached={handleStartReached}
          onEditMedia={handleEditMedia}
          onToggleFavoriteSticker={handleToggleFavoriteSticker}
          favoriteStickers={favoriteStickerUrls}
        />
      </div>

      {unreadNewCount > 0 && (
        <div className="absolute bottom-20 left-1/2 -translate-x-1/2 z-40">
          <button
            onClick={scrollToBottom}
            className="flex items-center gap-1.5 px-4 py-1.5 rounded-full bg-[var(--wine)]/90 text-white font-medium text-[13px] shadow-xl border border-white/20 backdrop-blur-md active:scale-95"
          >
            <span>↓ {unreadNewCount} new {unreadNewCount === 1 ? 'message' : 'messages'}</span>
          </button>
        </div>
      )}

      {editingMessage && (
        <div className="flex items-center justify-between bg-[#18181A]/95 backdrop-blur-2xl px-4 py-2 border-t border-white/10 text-white text-[13px]">
          <div className="flex flex-col">
            <span className="font-semibold text-white/70 mb-0.5 flex items-center gap-1.5"><Pencil className="w-3.5 h-3.5" /> Editing Message</span>
            <span className="line-clamp-1 opacity-50">{realMessages.find(m => m.id === editingMessage)?.content}</span>
          </div>
          <button onClick={() => { setEditingMessage(null); setDraft(""); }} className="p-2 hover:bg-white/10 rounded-full"><X className="w-4 h-4 text-white/50" /></button>
        </div>
      )}
      {replyingTo && (
        <div className="flex items-center justify-between bg-[#18181A]/95 backdrop-blur-2xl px-4 py-2 border-t border-white/10 text-white text-[13px]">
          <div className="flex flex-col">
            <span className="font-semibold text-white/70 mb-0.5 flex items-center gap-1.5"><Reply className="w-3.5 h-3.5" /> Replying to {realMessages.find(m => m.id === replyingTo)?.sender_id === myId ? "Yourself" : (partner?.nickname || partner?.name || "Partner")}</span>
            <span className="line-clamp-1 opacity-50">{getMessageSnippet(realMessages.find(m => m.id === replyingTo)) || "Message"}</span>
          </div>
          <button onClick={() => setReplyingTo(null)} className="p-2 hover:bg-white/10 rounded-full"><X className="w-4 h-4 text-white/50" /></button>
        </div>
      )}
      <ChatInput
        draft={draft}
        setDraft={setDraft}
        isOnline={isOnline}
        showEmojiPicker={showEmojiPicker}
        setShowEmojiPicker={setShowEmojiPicker}
        pickerTab={pickerTab}
        setPickerTab={setPickerTab}
        favorites={favorites}
        toggleFavorite={toggleFavorite}
        handleSendDirectURL={handleSendDirectURL}
        fileInputRef={fileInputRef}
        handleFileUpload={handleFileUpload}
        isRecording={isRecording}
        recordingTime={recordingTime}
        stopRecording={stopRecording}
        startRecording={startRecording}
        inputRef={inputRef}
        myId={myId}
        typingTimeoutRef={typingTimeoutRef}
        handleSend={handleSend}
        pendingMedia={pendingMedia}
        setPendingMedia={setPendingMedia}
        mediaCaption={mediaCaption}
        setMediaCaption={setMediaCaption}
        uploadMedia={uploadMedia}
      />
      <AnimatePresence>
        {/* Wallpaper Modal */}
        {showWallpaperModal && (
          <m.div initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }} className="fixed inset-0 z-[100] bg-black/80 flex items-center justify-center p-4">
            <m.div initial={{ scale: 0.95 }} animate={{ scale: 1 }} exit={{ scale: 0.95 }} className="bg-[#18181A]/90 backdrop-blur-md w-full max-w-sm rounded-[24px] overflow-hidden border border-white/10 shadow-2xl">
              <div className="p-4 border-b border-white/10 flex justify-between items-center bg-white/5">
                <h3 className="text-[17px] font-semibold text-white">Chat Wallpaper</h3>
                <button onClick={() => setShowWallpaperModal(false)} className="h-8 w-8 rounded-full bg-white/10 flex items-center justify-center text-white/70 hover:text-white">
                  <X className="h-5 w-5" />
                </button>
              </div>
              <div className="p-4 grid grid-cols-2 gap-3 max-h-[60vh] overflow-y-auto">
                <button onClick={() => { localStorage.setItem('chat_wallpaper', 'default'); setWallpaper('default'); setShowWallpaperModal(false); }} className={`h-32 rounded-xl border-2 ${wallpaper === 'default' ? 'border-[var(--gold)]' : 'border-transparent'} relative overflow-hidden`} style={{ background: 'var(--gradient)' }}>
                  <span className="absolute bottom-2 left-2 text-[12px] text-white/80 bg-black/40 px-2 rounded-full">Default</span>
                </button>
                <button onClick={() => { localStorage.setItem('chat_wallpaper', 'black'); setWallpaper('black'); setShowWallpaperModal(false); }} className={`h-32 rounded-xl border-2 ${wallpaper === 'black' ? 'border-[var(--gold)]' : 'border-transparent'} relative overflow-hidden bg-black`}>
                  <span className="absolute bottom-2 left-2 text-[12px] text-white/80 bg-white/20 px-2 rounded-full">Pure Black</span>
                </button>
                <button onClick={() => { localStorage.setItem('chat_wallpaper', 'https://images.unsplash.com/photo-1557682250-33bd709cbe85'); setWallpaper('https://images.unsplash.com/photo-1557682250-33bd709cbe85'); setShowWallpaperModal(false); }} className={`h-32 rounded-xl border-2 ${wallpaper === 'https://images.unsplash.com/photo-1557682250-33bd709cbe85' ? 'border-[var(--gold)]' : 'border-transparent'} relative overflow-hidden bg-cover bg-center`} style={{ backgroundImage: "url('https://images.unsplash.com/photo-1557682250-33bd709cbe85')" }}>
                  <span className="absolute bottom-2 left-2 text-[12px] text-white/80 bg-black/40 px-2 rounded-full">Purple Dream</span>
                </button>
                <button onClick={() => { localStorage.setItem('chat_wallpaper', 'https://images.unsplash.com/photo-1519681393784-d120267933ba'); setWallpaper('https://images.unsplash.com/photo-1519681393784-d120267933ba'); setShowWallpaperModal(false); }} className={`h-32 rounded-xl border-2 ${wallpaper === 'https://images.unsplash.com/photo-1519681393784-d120267933ba' ? 'border-[var(--gold)]' : 'border-transparent'} relative overflow-hidden bg-cover bg-center`} style={{ backgroundImage: "url('https://images.unsplash.com/photo-1519681393784-d120267933ba')" }}>
                  <span className="absolute bottom-2 left-2 text-[12px] text-white/80 bg-black/40 px-2 rounded-full">Mountains</span>
                </button>
                <button onClick={() => { setShowWallpaperModal(false); setShowCustomWallpaperPrompt(true); }} className="h-32 rounded-xl border-2 border-transparent relative overflow-hidden bg-white/5 flex flex-col items-center justify-center cursor-pointer active:scale-95 hover:bg-white/10">
                  <ImagePlus className="h-8 w-8 text-white/50 mb-1" />
                  <span className="text-[12px] text-white/80 font-medium">Custom</span>
                </button>
              </div>
            </m.div>
          </m.div>
        )}

        {/* Custom Wallpaper Prompt */}
        {showCustomWallpaperPrompt && (
          <m.div initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }} className="fixed inset-0 z-[100] bg-black/80 flex items-center justify-center p-4">
            <m.div initial={{ scale: 0.95 }} animate={{ scale: 1 }} exit={{ scale: 0.95 }} className="bg-[#18181A]/90 backdrop-blur-md w-full max-w-sm rounded-[24px] overflow-hidden border border-white/10 shadow-2xl p-5">
              <h3 className="text-[18px] font-semibold text-white mb-2">Custom Wallpaper</h3>
              <p className="text-[14px] text-white/60 mb-6">Choose an image from your device to set as your chat background.</p>
              <div className="flex gap-3">
                <button onClick={() => setShowCustomWallpaperPrompt(false)} className="flex-1 py-3 rounded-xl bg-white/5 text-white font-medium active:scale-95">Cancel</button>
                <label className="flex-1 py-3 rounded-xl bg-[var(--wine)] text-white font-medium flex items-center justify-center cursor-pointer active:scale-95 shadow-md">
                  Select Image
                  <input type="file" accept="image/*" className="hidden" onChange={(e) => { handleWallpaperUpload(e); setShowCustomWallpaperPrompt(false); }} />
                </label>
              </div>
            </m.div>
          </m.div>
        )}

        {/* Username Modal */}
        {showUsernameModal && (
          <m.div initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }} className="fixed inset-0 z-[100] bg-black/80 flex items-center justify-center p-4">
            <m.div initial={{ scale: 0.95 }} animate={{ scale: 1 }} exit={{ scale: 0.95 }} className="bg-[#18181A]/90 backdrop-blur-md w-full max-w-sm rounded-[24px] overflow-hidden border border-white/10 shadow-2xl p-5">
              <h3 className="text-[18px] font-semibold text-white mb-2">Change Username</h3>
              <p className="text-[14px] text-white/60 mb-4">Set a custom nickname for {partnerDisplay}.</p>
              <input
                type="text"
                value={newUsername}
                onChange={(e) => setNewUsername(e.target.value)}
                placeholder="Nickname"
                className="w-full bg-white/5 border border-white/10 rounded-xl px-4 py-3 text-white placeholder:text-white/30 focus:outline-none focus:border-[var(--wine)] mb-5"
              />
              <div className="flex gap-3">
                <button onClick={() => setShowUsernameModal(false)} className="flex-1 py-3 rounded-xl bg-white/5 text-white/70 font-medium active:bg-white/10">Cancel</button>
                <button onClick={() => {
                  if (newUsername.trim()) {
                    localStorage.setItem('partner_name', newUsername.trim());
                    window.dispatchEvent(new Event("storage")); // Trigger layout update
                  }
                  setShowUsernameModal(false);
                }} className="flex-1 py-3 rounded-xl bg-[var(--wine)] text-white font-medium active:brightness-110 shadow-md">Save</button>
              </div>
            </m.div>
          </m.div>
        )}

        {/* Media Modal */}
        {showMediaModal && (
          <m.div initial={{ y: "100%" }} animate={{ y: 0 }} exit={{ y: "100%" }} transition={{ type: "spring", stiffness: 300, damping: 30 }} className="fixed inset-0 z-[100] bg-[#18181A] flex flex-col">
            <div className="shrink-0 p-4 border-b border-white/10 flex items-center gap-4 bg-[#18181A] pt-[max(env(safe-area-inset-top),1rem)]">
              <button onClick={() => setShowMediaModal(false)} className="h-10 w-10 shrink-0 flex items-center justify-center rounded-full bg-[#18181A]/80 backdrop-blur-xl border border-white/10 text-white shadow-lg active:scale-95">
                <ChevronLeft className="h-6 w-6 mr-0.5" strokeWidth={3} />
              </button>
              <h3 className="text-[18px] font-semibold text-white">Media, Links & Docs</h3>
            </div>
            <div className="flex-1 overflow-y-auto p-2 bg-[#18181A]">
              <div className="grid grid-cols-3 gap-1">
                {timeline.filter(item => item.kind === 'message' && (item.data.type === 'image' || item.data.type === 'video')).map(item => (
                  <div key={item.data.id} className="aspect-square bg-white/5 rounded-md overflow-hidden relative">
                    {item.data.type === 'image' ? (
                      <img src={item.data.content} alt="" className="w-full h-full object-cover" />
                    ) : (
                      <div className="w-full h-full flex items-center justify-center bg-black/50 relative">
                        <Video className="h-8 w-8 text-white/50" />
                      </div>
                    )}
                  </div>
                ))}
                {timeline.filter(item => item.kind === 'message' && (item.data.type === 'image' || item.data.type === 'video')).length === 0 && (
                  <div className="col-span-3 py-20 text-center text-white/40">
                    No media shared yet.
                  </div>
                )}
              </div>
            </div>
          </m.div>
        )}
        {showAvatarModal && (
          <m.div initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }} className="fixed inset-0 z-[100] flex items-center justify-center bg-black/60 backdrop-blur-sm p-4">
            <m.div initial={{ scale: 0.95 }} animate={{ scale: 1 }} exit={{ scale: 0.95 }} className="bg-[#18181A] border border-white/10 rounded-3xl p-6 w-full max-w-[320px] shadow-2xl flex flex-col items-center">
              <h3 className="text-[20px] font-semibold text-white mb-2 text-center">Change Profile Picture?</h3>
              <p className="text-white/60 text-[14px] text-center mb-6">
                Would you like to change {partnerDisplay}&apos;s profile picture?
              </p>
              <div className="w-full flex flex-col gap-3">
                <label className="flex items-center justify-center w-full py-3 rounded-xl bg-[var(--wine)] text-white font-medium active:brightness-110 shadow-md cursor-pointer">
                  Choose Image
                  <input type="file" accept="image/*" className="hidden" onChange={(e) => {
                    handlePartnerAvatarUpload(e);
                    setShowAvatarModal(false);
                  }} />
                </label>
                <button onClick={() => setShowAvatarModal(false)} className="w-full py-3 rounded-xl bg-white/5 text-white/70 font-medium active:bg-white/10">
                  Cancel
                </button>
              </div>
            </m.div>
          </m.div>
        )}
      </AnimatePresence>
    </m.main>
    </MotionProvider>
  );
}


















