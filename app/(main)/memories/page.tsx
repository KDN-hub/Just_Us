"use client";

import Link from "next/link";
import { ChevronLeft, Plus } from "lucide-react";
import { useEffect, useRef, useState, type FormEvent } from "react";
import MemoryCard from "@/components/MemoryCard";
import MemoryMediaPicker from "@/components/MemoryMediaPicker";
import { addMemory, deleteMemory, getMemories, getMemoryAuthor, removeMemoryFile, updateMemory, type Memory, type MemoryFields } from "@/lib/memories";

const panel = "card-glow rounded-2xl border border-white/10 bg-[#18181A] p-5";
const field = "mt-1 w-full rounded-xl border border-white/15 bg-black/25 px-3 py-2.5 text-base text-cream [color-scheme:dark] focus-visible:outline focus-visible:outline-2 focus-visible:outline-gold";
const button = "inline-flex min-h-11 items-center justify-center gap-2 rounded-xl px-4 text-sm font-semibold focus-visible:outline focus-visible:outline-2 focus-visible:outline-gold disabled:opacity-50";
const secondary = `${button} border border-white/15 bg-white/5 hover:bg-white/10`;
const primary = `${button} bg-wine text-cream hover:bg-wine-light`;

function localDate() {
  const now = new Date();
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}-${String(now.getDate()).padStart(2, "0")}`;
}

function MemoryForm({ memory, onClose, onSaved }: { memory?: Memory; onClose: () => void; onSaved: () => void }) {
  const [fields, setFields] = useState<MemoryFields>(memory ? {
    title: memory.title, caption: memory.caption, happened_on: memory.happened_on, show_on_calendar: memory.show_on_calendar, repeat_yearly: memory.repeat_yearly,
  } : { title: "", caption: "", happened_on: localDate(), show_on_calendar: false, repeat_yearly: false });
  const [file, setFile] = useState<File>();
  const [preview, setPreview] = useState("");
  const [checkingVideo, setCheckingVideo] = useState(false);
  const [mediaError, setMediaError] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const requestId = useRef<string>();
  const saving = useRef(false);

  useEffect(() => {
    if (!file) return;
    const url = URL.createObjectURL(file);
    setPreview(url);
    return () => URL.revokeObjectURL(url);
  }, [file]);

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (saving.current || checkingVideo || mediaError) return;
    const title = fields.title.trim();
    if (!title) {
      setError("Add a title for this memory.");
      return;
    }

    saving.current = true;
    setBusy(true);
    setError("");
    const { repeat_yearly, ...details } = fields;
    const draft = {
      ...details,
      title,
      caption: fields.caption.trim(),
      ...(repeat_yearly || memory?.repeat_yearly ? { repeat_yearly } : {}),
    };
    try {
      if (memory) await updateMemory(memory.id, draft);
      else {
        requestId.current ??= crypto.randomUUID();
        await addMemory(requestId.current, draft, file);
      }
      onSaved();
    } catch {
      setError("Couldn’t save this memory. Your draft is still here. Try again.");
    } finally {
      saving.current = false;
      setBusy(false);
    }
  }

  return (
    <form onSubmit={save} className={panel}>
      <h2 className="mb-4 text-lg font-semibold">{memory ? "Edit memory" : "Add a memory"}</h2>
      <fieldset disabled={busy} className="min-w-0 space-y-4">
        {!memory && (
          <>
            <p className="text-sm font-medium text-white/75">Photo or video (optional)</p>
            <MemoryMediaPicker onChange={(selected) => {
              setPreview("");
              setMediaError("");
              setCheckingVideo(selected.type.startsWith("video/"));
              setFile(selected);
            }} />
            {file && preview && (
              file.type.startsWith("video/") ? (
                <video src={preview} controls playsInline preload="metadata" aria-label="Video preview" className="max-h-64 w-full rounded-xl bg-black object-contain"
                  onLoadedMetadata={(event) => {
                    const duration = event.currentTarget.duration;
                    if (Number.isFinite(duration) && duration > 60) setMediaError("Choose a clip that is 60 seconds or shorter.");
                    setCheckingVideo(false);
                  }}
                  onError={() => {
                    setCheckingVideo(false);
                    setMediaError("This video can’t play in this browser. Try another clip or format.");
                  }} />
              ) : (
                // This URL points to a local file, so the Next.js image optimizer can't load it.
                // eslint-disable-next-line @next/next/no-img-element
                <img src={preview} alt="Selected memory preview" onError={() => setMediaError("This photo can’t be opened. Try another file.")} className="max-h-64 w-full rounded-xl bg-black object-contain" />
              )
            )}
            {file && <button type="button" className={secondary} onClick={() => {
              setFile(undefined);
              setPreview("");
              setCheckingVideo(false);
              setMediaError("");
            }}>Remove attachment</button>}
          </>
        )}
        <label className="block text-sm font-medium">Title
          <input required maxLength={100} className={field} value={fields.title} onChange={(event) => setFields({ ...fields, title: event.target.value })} />
        </label>
        <label className="block text-sm font-medium">Date
          <input required type="date" className={field} value={fields.happened_on} onChange={(event) => setFields({ ...fields, happened_on: event.target.value })} />
        </label>
        <label className="block text-sm font-medium">Caption (optional)
          <textarea rows={3} maxLength={1000} className={field} value={fields.caption} onChange={(event) => setFields({ ...fields, caption: event.target.value })} />
        </label>
        <label className="flex min-h-11 items-center gap-3 text-sm font-medium">
          <input type="checkbox" checked={fields.show_on_calendar} onChange={(event) => setFields({
            ...fields,
            show_on_calendar: event.target.checked,
            repeat_yearly: event.target.checked && fields.repeat_yearly,
          })}
            className="h-5 w-5 accent-gold" />
          Show on Calendar
        </label>
        {fields.show_on_calendar && (
          <div>
            <label className="flex min-h-11 items-center gap-3 text-sm font-medium">
              <input type="checkbox" checked={fields.repeat_yearly} onChange={(event) => setFields({ ...fields, repeat_yearly: event.target.checked })}
                aria-describedby="memory-repeat-help" className="h-5 w-5 accent-gold" />
              Repeat yearly
            </label>
            <p id="memory-repeat-help" className="text-sm text-white/70">Show this anniversary on the same month and day in later years.</p>
          </div>
        )}
        {(error || mediaError) && <p role="alert" className="text-sm text-red-300">{mediaError || error}</p>}
        <div className="flex flex-wrap gap-2">
          <button type="submit" disabled={checkingVideo || Boolean(mediaError)} className={primary}>{busy ? "Saving…" : checkingVideo ? "Checking video…" : "Save memory"}</button>
          <button type="button" onClick={onClose} className={secondary}>Cancel</button>
        </div>
      </fieldset>
    </form>
  );
}

export default function MemoriesPage() {
  const [memories, setMemories] = useState<Memory[]>([]);
  const [author, setAuthor] = useState<string | null>(null);
  const [hasMore, setHasMore] = useState(false);
  const [loading, setLoading] = useState(true);
  const [loadingMore, setLoadingMore] = useState(false);
  const [error, setError] = useState("");
  const [refresh, setRefresh] = useState(0);
  const [form, setForm] = useState<Memory | "new" | null>(null);
  const [confirmId, setConfirmId] = useState<string | null>(null);
  const [deleting, setDeleting] = useState(false);
  const [cleanupPath, setCleanupPath] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    setLoading(true);
    setError("");
    Promise.all([getMemories(), getMemoryAuthor()]).then(([page, userId]) => {
      if (!active) return;
      setMemories(page.memories);
      setHasMore(page.hasMore);
      setAuthor(userId);
      if (!userId) setError("Sign in with a linked Just Us account to add memories.");
    }).catch(() => {
      if (active) setError("Couldn’t load memories. Try again.");
    }).finally(() => {
      if (active) setLoading(false);
    });
    return () => { active = false; };
  }, [refresh]);

  async function loadMore() {
    setLoadingMore(true);
    setError("");
    try {
      const page = await getMemories(memories[memories.length - 1]);
      setMemories((current) => {
        const seen = new Set(current.map((memory) => memory.id));
        return [...current, ...page.memories.filter((memory) => !seen.has(memory.id))];
      });
      setHasMore(page.hasMore);
    } catch {
      setError("Couldn’t load more memories. Try again.");
    } finally {
      setLoadingMore(false);
    }
  }

  async function remove(memory: Memory) {
    setDeleting(true);
    setError("");
    try {
      if (!await deleteMemory(memory)) setCleanupPath(memory.media_path);
      setConfirmId(null);
      setRefresh((current) => current + 1);
    } catch {
      setError("Couldn’t delete this memory. Try again.");
    } finally {
      setDeleting(false);
    }
  }

  return (
    <main className="mx-auto min-h-full max-w-5xl space-y-6 px-6 pb-28 pt-[max(env(safe-area-inset-top,0px),4.5rem)] text-cream md:pb-12 md:pt-10">
      <Link href="/home" className="inline-flex items-center gap-1 text-sm text-white/75 hover:text-white"><ChevronLeft size={17} aria-hidden="true" />Home</Link>
      <header className="flex flex-wrap items-center justify-between gap-3">
        <h1 className="font-notch text-3xl font-bold">Our memories</h1>
        {author && !form && <button className={primary} type="button" onClick={() => setForm("new")}><Plus size={18} aria-hidden="true" />Add a memory</button>}
      </header>
      {form && <MemoryForm key={form === "new" ? form : form.id} memory={form === "new" ? undefined : form}
        onClose={() => setForm(null)} onSaved={() => { setForm(null); setRefresh((current) => current + 1); }} />}
      {loading && <p role="status" className="text-white/70">Loading memories…</p>}
      {error && <div className={panel}><p role="alert" className="text-red-300">{error}</p><button type="button" className={`${secondary} mt-3`} onClick={() => setRefresh((current) => current + 1)}>Reload timeline</button></div>}
      {cleanupPath && (
        <div className={panel}>
          <p role="status">The entry was deleted. Its private file still needs to be removed.</p>
          <button type="button" className={`${secondary} mt-3`} onClick={async () => {
            if (await removeMemoryFile(cleanupPath)) setCleanupPath(null);
            else setError("Couldn’t remove the private file. Try again.");
          }}>Retry file removal</button>
        </div>
      )}
      {!loading && !error && !memories.length && <p className={panel}>Your scrapbook is empty. Add a memory to start it.</p>}
      {!loading && <div className="grid items-start gap-4 sm:grid-cols-2">
        {memories.map((memory) => (
          <MemoryCard key={memory.id} memory={memory} actions={author === memory.author_id && !form ? (
            confirmId === memory.id ? (
              <div className="space-y-2 pt-2">
                <p className="text-sm">Delete this memory for both of you?</p>
                <div className="flex flex-wrap gap-2">
                  <button type="button" disabled={deleting} className={primary} onClick={() => void remove(memory)}>Delete memory</button>
                  <button type="button" disabled={deleting} className={secondary} onClick={() => setConfirmId(null)}>Cancel</button>
                </div>
              </div>
            ) : (
              <div className="flex flex-wrap gap-2 pt-2">
                <button type="button" className={secondary} disabled={deleting} onClick={() => setForm(memory)}>Edit</button>
                <button type="button" className={secondary} disabled={deleting || Boolean(cleanupPath)} onClick={() => setConfirmId(memory.id)}>Delete</button>
              </div>
            )
          ) : undefined} />
        ))}
      </div>}
      {!loading && hasMore && <button type="button" className={secondary} disabled={loadingMore} onClick={() => void loadMore()}>{loadingMore ? "Loading…" : "Load more"}</button>}
    </main>
  );
}
