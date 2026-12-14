import Image from "next/image";
import Link from "next/link";
import { ChevronRight, Images, Video } from "lucide-react";
import { formatMemoryDate, type Memory } from "@/lib/memories";

export function MemoriesCover({ memory }: { memory?: Memory }) {
  return (
    <Link href="/memories" className="card-glow relative flex min-h-44 items-end overflow-hidden rounded-2xl border border-white/10 bg-[#18181A] p-5 text-cream shadow-lg focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-gold">
      {memory?.media_kind === "photo" && memory.mediaUrl ? (
        <>
          <Image src={memory.mediaUrl} alt="" fill unoptimized className="object-cover" />
          <div aria-hidden="true" className="absolute inset-0 bg-gradient-to-t from-black via-black/35 to-transparent" />
        </>
      ) : memory?.media_kind === "video" ? (
        <Video aria-hidden="true" className="absolute right-6 top-5 h-7 w-7 text-gold" />
      ) : (
        <Images aria-hidden="true" className="absolute right-6 top-5 h-7 w-7 text-gold" />
      )}
      <div className="relative flex w-full items-end justify-between gap-3">
        <div className="min-w-0">
          <p className="text-xs font-semibold uppercase tracking-widest text-gold">Our memories</p>
          <h2 className="mt-1 break-words text-lg font-semibold">{memory?.title ?? "Open our scrapbook"}</h2>
          {memory && <time dateTime={memory.happened_on} className="mt-1 block text-sm text-white/85">{formatMemoryDate(memory.happened_on)}</time>}
        </div>
        <ChevronRight aria-hidden="true" className="h-5 w-5 shrink-0" />
      </div>
    </Link>
  );
}

export default function MemoryCard({ memory, actions }: { memory: Memory; actions?: React.ReactNode }) {
  return (
    <article className="card-glow overflow-hidden rounded-2xl border border-white/10 bg-[#18181A] text-cream shadow-lg">
      {memory.mediaUrl ? memory.media_kind === "photo" ? (
        <a href={memory.mediaUrl} target="_blank" rel="noopener noreferrer" aria-label={`Open full-size photo for ${memory.title} (new tab)`}
          className="relative block aspect-[4/3] bg-black/40 focus-visible:z-10 focus-visible:outline focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-gold">
          <Image src={memory.mediaUrl} alt={memory.title} fill unoptimized className="object-contain" />
        </a>
      ) : (
        <video src={memory.mediaUrl} aria-label={memory.title} controls playsInline preload="metadata" className="aspect-[4/3] w-full bg-black object-contain" />
      ) : memory.media_path && <p className="px-5 pt-4 text-sm text-white/65">Media is unavailable. Reload to try again.</p>}
      <div className="space-y-2 p-5">
        <time dateTime={memory.happened_on} className="text-xs font-medium text-gold">{formatMemoryDate(memory.happened_on)}</time>
        <h2 className="break-words text-lg font-semibold">{memory.title}</h2>
        {memory.repeat_yearly && <p className="text-sm text-gold">Repeats yearly on Calendar</p>}
        {memory.caption && <p className="whitespace-pre-wrap break-words text-sm text-white/75">{memory.caption}</p>}
        {actions}
      </div>
    </article>
  );
}
