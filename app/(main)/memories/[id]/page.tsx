"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { ChevronLeft } from "lucide-react";
import MemoryCard from "@/components/MemoryCard";
import { getMemory, type Memory } from "@/lib/memories";

export default function MemoryPage({ params }: { params: { id: string } }) {
  const [memory, setMemory] = useState<Memory | null>();
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    let active = true;
    setMemory(undefined);
    setFailed(false);
    void getMemory(params.id).then((entry) => {
      if (active) setMemory(entry);
    }).catch(() => {
      if (active) setFailed(true);
    });
    return () => { active = false; };
  }, [params.id]);

  return (
    <main className="mx-auto min-h-full max-w-2xl space-y-6 px-6 pb-28 pt-[max(env(safe-area-inset-top,0px),4.5rem)] text-cream md:pb-12 md:pt-10">
      <Link href="/memories" className="inline-flex items-center gap-1 text-sm text-white/75 hover:text-white"><ChevronLeft size={17} aria-hidden="true" />Our memories</Link>
      {memory ? <MemoryCard memory={memory} /> : failed ? (
        <p role="alert">Couldn’t load this memory.</p>
      ) : memory === null ? <p>Memory unavailable.</p> : <p role="status">Loading memory…</p>}
    </main>
  );
}
