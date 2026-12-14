"use client";

import Link from "next/link";
import { CalendarDays, MessageCircle } from "lucide-react";
import { useEffect, useState } from "react";
import { MemoriesCover } from "@/components/MemoryCard";
import { getMemories, type Memory } from "@/lib/memories";
import { getUpcomingPlan, type UpcomingPlan } from "@/lib/calendar";

function UpcomingDate({ plan }: { plan: UpcomingPlan }) {
  const date = new Date(`${plan.date_str}T${plan.start_time || "00:00"}`);
  const day = date.toLocaleDateString(undefined, { weekday: "long" });
  const month = date.toLocaleDateString(undefined, { month: "short" });
  const time = plan.start_time ? date.toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" }) : null;

  return (
    <div className="mt-3 flex items-center gap-4 rounded-xl border border-white/10 bg-black/20 p-3">
      <div aria-hidden="true" className="min-w-11 shrink-0 border-r border-gold/40 pr-3 text-center">
        <div className="text-lg font-semibold leading-tight">{date.getDate()}</div>
        <div className="text-[11px] uppercase text-cream/75">{month}</div>
      </div>
      <div className="min-w-0 grow">
        <p className="break-words font-semibold">{plan.title}</p>
        <time dateTime={plan.start_time ? `${plan.date_str}T${plan.start_time}` : plan.date_str} className="text-sm text-cream/75">
          <span className="sr-only">{month} {date.getDate()}, </span>{day}{time ? ` · ${time}` : ""}
        </time>
      </div>
      <CalendarDays aria-hidden="true" className="h-5 w-5 shrink-0 text-gold" />
    </div>
  );
}

export default function HomePage() {
  const [partnerName, setPartnerName] = useState("");
  const [latestMemory, setLatestMemory] = useState<Memory>();
  const [upcoming, setUpcoming] = useState<UpcomingPlan | null>();
  const [calendarError, setCalendarError] = useState(false);

  useEffect(() => {
    let active = true;
    void getMemories(undefined, 1).then(({ memories }) => {
      if (active) setLatestMemory(memories[0]);
    }).catch(() => {});
    void getUpcomingPlan().then((plan) => {
      if (active) setUpcoming(plan);
    }).catch(() => {
      if (active) setCalendarError(true);
    });
    return () => { active = false; };
  }, []);

  useEffect(() => {
    const fetchPartnerName = async () => {
      // Optimistically use local storage
      const localPartner = localStorage.getItem("partner_name");
      if (localPartner) {
        setPartnerName(localPartner);
      }

      // We only fetch from DB if we don't have it locally, to prevent redundant calls 
      // since the layout is already fetching it and updating local storage.
      if (!localPartner) {
        import("@/lib/supabase").then(async ({ supabase }) => {
          const myId = localStorage.getItem("user_id");
          if (!myId) return;

          const { data: conv } = await supabase.from("conversation").select("user_a_id, user_b_id").maybeSingle();
          if (!conv) return;

          const partnerId = conv.user_a_id === myId ? conv.user_b_id : conv.user_a_id;
          const { data: partner } = await supabase.from("users").select("name, nickname").eq("id", partnerId).maybeSingle();
          
          if (partner) {
            const nameToUse = partner.nickname || partner.name;
            setPartnerName(nameToUse);
            localStorage.setItem("partner_name", nameToUse);
          }
        });
      }
    };
    
    // Listen for storage changes in case the layout updates it
    const handleStorage = () => {
      const pn = localStorage.getItem("partner_name");
      if (pn) setPartnerName(pn);
    };
    window.addEventListener("storage", handleStorage);
    
    fetchPartnerName();

    return () => window.removeEventListener("storage", handleStorage);
  }, []);

  return (
    <div 
      className="relative flex min-h-full w-full flex-col px-6 pb-28 pt-[max(env(safe-area-inset-top,0px),4.5rem)] md:mx-auto md:max-w-2xl md:pb-12 md:pt-10"
    >
      <div>
        <h1 className="text-[32px] font-bold text-white tracking-tight" style={{ fontFamily: "var(--font-fraunces), serif" }}>
          {partnerName ? partnerName : "..."}
        </h1>
        <p className="text-white/70 mt-1">Your space.</p>
      </div>

      <div className="mt-8 flex flex-col gap-4">
        {/* Temporary entry point to the actual chat room until the design is finalized */}
        <Link href="/chat">
          <div 
            className="card-glow flex items-center gap-4 rounded-2xl border border-white/10 bg-[#18181A]/90 p-4 backdrop-blur-md shadow-lg  hover:scale-[1.02] active:scale-[0.98]"
          >
            <div className="flex h-12 w-12 items-center justify-center rounded-full bg-[var(--wine)] text-white">
              <MessageCircle className="h-6 w-6" />
            </div>
            <div className="flex-1">
              <h2 className="text-[17px] font-semibold text-white">Our Chat</h2>
              <p className="text-[14px] text-white/70 line-clamp-1">Tap to enter the conversation...</p>
            </div>
          </div>
        </Link>
        <MemoriesCover memory={latestMemory} />
        <Link href="/calendar" className="card-glow rounded-2xl border border-white/10 bg-[#18181A] p-4 text-cream shadow-lg focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-gold">
          <h2 className="font-semibold">Up next</h2>
          {upcoming ? <UpcomingDate plan={upcoming} /> : (
            <p className="mt-1 text-sm text-cream/75">{calendarError ? "Open Calendar to view your plans." : upcoming === null ? "No upcoming plans. Open Calendar to add one." : "Loading your plans…"}</p>
          )}
        </Link>
      </div>
    </div>
  );
}
