"use client";

import { useEffect, useState, useRef } from "react";
import dynamic from "next/dynamic";
import { usePathname, useRouter } from "next/navigation";
import { Heart, MessageSquare } from "lucide-react";
import { supabase } from "@/lib/supabase";

const CONVERSATION_ID = "c0000000-0000-0000-0000-000000000003";

// The nudge button needs framer-motion (drag), so it's loaded lazily and only
// on routes that actually render the overlay. Keeping the import here would
// pull framer-motion into the First Load JS of /login, /signin and onboarding.
const NudgeButton = dynamic(() => import("@/components/NudgeButton"));

export default function GlobalOverlay() {
  const pathname = usePathname();
  const router = useRouter();
  const [myId, setMyId] = useState<string | null>(null);
  const channelRef = useRef<any>(null);
  const pathnameRef = useRef(pathname);
  const toastTimersRef = useRef<NodeJS.Timeout[]>([]);
  
  const [toasts, setToasts] = useState<Array<{ id: string; title: string; body: string; type: string }>>([]);

  const isExcludedRoute = !pathname || pathname === "/login" || pathname === "/signin" || pathname === "/" || pathname.startsWith("/onboarding");

  useEffect(() => {
    if (!myId) {
      const id = localStorage.getItem("user_id") || localStorage.getItem("my_id");
      if (id) setMyId(id);
    }
  }, [pathname, myId]);

  useEffect(() => {
    pathnameRef.current = pathname;
  }, [pathname]);

  useEffect(() => {
    return () => {
      toastTimersRef.current.forEach((t) => clearTimeout(t));
      toastTimersRef.current = [];
    };
  }, []);

  useEffect(() => {
    if (!myId || isExcludedRoute) return;

    // Use a unique channel for notifications
    const channel = supabase.channel("chat_signal");
    
    channel.on("broadcast", { event: "nudge" }, (payload) => {
      if (payload.payload?.userId !== myId && pathnameRef.current !== '/chat') {
        addToast("Nudge! 💖", "Your partner sent you a nudge!", "nudge");
        if (typeof navigator !== 'undefined' && navigator.vibrate) navigator.vibrate([100, 50, 100]);
      }
    });

    channel.on("broadcast", { event: "message" }, (payload) => {
      if (payload.payload?.userId !== myId && pathnameRef.current !== '/chat') {
         let preview = payload.payload?.content || "Sent a message";
         if (preview.startsWith("IMAGE_URL:")) preview = "Sent an image";
         if (preview.startsWith("VIDEO_URL:")) preview = "Sent a video";
         if (preview.startsWith("AUDIO_URL:")) preview = "Sent a voice note";
        addToast("New Message", preview, "message");
        if (typeof navigator !== 'undefined' && navigator.vibrate) navigator.vibrate([200]);
      }
    });

    channel.subscribe();
    channelRef.current = channel;

    return () => {
      supabase.removeChannel(channel);
    };
  }, [myId, isExcludedRoute]);

  const addToast = (title: string, body: string, type: string) => {
    const id = Math.random().toString();
    setToasts((prev) => [...prev, { id, title, body, type }]);
    const timer = setTimeout(() => {
      setToasts((prev) => prev.filter((t) => t.id !== id));
    }, 4000);
    toastTimersRef.current.push(timer);
  };

  const handleSendNudge = async () => {
    if (!myId || !channelRef.current) return;
    
    // Broadcast nudge
    channelRef.current.send({
      type: "broadcast",
      event: "nudge",
      payload: { userId: myId, userName: typeof window !== 'undefined' ? localStorage.getItem('user_name') || 'Your partner' : 'Your partner' }
    });
    
    // Optimistic UI for sender
    if (typeof navigator !== 'undefined' && navigator.vibrate) navigator.vibrate(50);
    
    // Save through the same local-first outbox as the chat composer. The old
    // direct insert omitted conversation_id and bypassed offline queueing.
    // Dynamic import keeps Dexie out of public-page bundles.
    const { sendLocalMessage } = await import("@/lib/sync");
    await sendLocalMessage({
      id: crypto.randomUUID(),
      conversation_id: CONVERSATION_ID,
      sender_id: myId,
      body: "NUDGE_PING_💖",
      type: "text",
    });
  };

  if (!myId || isExcludedRoute) {
    return null;
  }

  return (
    <>
      {/* Toasts Container */}
      <div className="fixed top-0 left-0 right-0 z-[100] flex flex-col items-center gap-2 p-4 pointer-events-none pt-[max(env(safe-area-inset-top,0px),1rem)]">
        {toasts.map((t) => (
            <div
              key={t.id}
              className="card-glow animate-toast-in bg-[#18181A]/90 backdrop-blur-xl border border-white/10 p-4 rounded-2xl shadow-2xl w-full max-w-sm pointer-events-auto flex items-center gap-4 cursor-pointer"
              onClick={() => router.push('/chat')}
            >
              <div className="h-10 w-10 rounded-full bg-white/10 flex items-center justify-center shrink-0">
                {t.type === 'nudge' ? <Heart className="h-5 w-5 text-red-500 fill-current" /> : <MessageSquare className="h-5 w-5 text-white/80" />}
              </div>
              <div className="flex-col min-w-0 flex-1">
                 <div className="text-white font-medium text-[15px]">{t.title}</div>
                 <div className="text-white/60 text-[13px] truncate">{t.body}</div>
              </div>
            </div>
          ))}
      </div>

      {/* Floating Nudge Button (framer-motion drag, loaded lazily) */}
      <NudgeButton onSend={handleSendNudge} />
    </>
  );
}
