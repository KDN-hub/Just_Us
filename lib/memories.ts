import { supabase } from "@/lib/supabase";
import { memoryOccurrences, type MemoryOccurrence } from "@/lib/memoryAnniversaries";

const bucket = supabase.storage.from("memories");
const mediaTypes = ["image/jpeg", "image/png", "image/webp", "image/gif", "image/avif", "video/mp4", "video/quicktime", "video/webm"];
const pageSize = 12;

export type Memory = {
  id: string;
  author_id: string;
  title: string;
  caption: string;
  happened_on: string;
  media_kind: "photo" | "video" | null;
  media_path: string | null;
  show_on_calendar: boolean;
  repeat_yearly: boolean;
  created_at: string;
  mediaUrl: string | null;
};

export type MemoryFields = Pick<Memory, "title" | "caption" | "happened_on" | "show_on_calendar" | "repeat_yearly">;
type MemoryWriteFields = Omit<MemoryFields, "repeat_yearly"> & { repeat_yearly?: boolean };
type MemoryRow = Omit<Memory, "mediaUrl">;

export function validateMemoryFile(file: File) {
  if (!mediaTypes.includes(file.type)) return "Choose a JPEG, PNG, WebP, GIF, AVIF, MP4, MOV, or WebM file.";
  if (!file.size || file.size > 50 * 1024 * 1024) return "Choose a file smaller than 50 MB that isn’t empty.";
  return null;
}

export function formatMemoryDate(date: string) {
  return new Intl.DateTimeFormat(undefined, { dateStyle: "long", timeZone: "UTC" }).format(new Date(`${date}T00:00:00Z`));
}

export async function getMemoryAuthor(): Promise<string | null> {
  const { data, error } = await supabase.rpc("current_app_user");
  if (error) throw error;
  return data;
}

async function withMediaUrls(rows: MemoryRow[]): Promise<Memory[]> {
  const paths = rows.flatMap((row) => row.media_path ? [row.media_path] : []);
  const { data: urls } = paths.length ? await bucket.createSignedUrls(paths, 3600) : { data: [] };
  const signed = new Map(urls?.map((entry) => [entry.path, entry.signedUrl]));
  return rows.map((row) => ({ ...row, show_on_calendar: row.show_on_calendar ?? false, repeat_yearly: row.repeat_yearly ?? false, mediaUrl: row.media_path ? signed.get(row.media_path) || null : null }));
}

export async function getMemory(id: string) {
  const { data, error } = await supabase.from("memories").select("*").eq("id", id).maybeSingle();
  if (error) throw error;
  if (!data) return null;
  const [memory] = await withMediaUrls([data]);
  return memory;
}

export async function getCalendarMemories(first: string, last: string): Promise<MemoryOccurrence[]> {
  const { data, error } = await supabase.from("memories").select("id, title, happened_on, repeat_yearly")
    .eq("show_on_calendar", true).lte("happened_on", last)
    .or(`happened_on.gte.${first},repeat_yearly.eq.true`);
  if (error?.code === "42703") {
    const legacy = await supabase.from("memories").select("id, title, happened_on")
      .eq("show_on_calendar", true).gte("happened_on", first).lte("happened_on", last);
    if (legacy.error) throw legacy.error;
    return memoryOccurrences(legacy.data.map((memory) => ({ ...memory, repeat_yearly: false })), first, last);
  }
  if (error) throw error;
  return memoryOccurrences(data, first, last);
}

export async function getMemories(after?: Memory, limit = pageSize) {
  const query = supabase.from("memories").select("*")
    .order("happened_on", { ascending: false }).order("created_at", { ascending: false }).order("id", { ascending: false });
  if (after) {
    const date = after.happened_on;
    const created = after.created_at;
    query.or(`happened_on.lt.${date},and(happened_on.eq.${date},created_at.lt.${created}),and(happened_on.eq.${date},created_at.eq.${created},id.lt.${after.id})`);
  }
  const { data, error } = await query.limit(limit + 1);
  if (error) throw error;

  const memories = await withMediaUrls(data.slice(0, limit));
  return { memories, hasMore: data.length > limit };
}

export async function addMemory(id: string, fields: MemoryWriteFields, file?: File) {
  if (file) {
    const validationError = validateMemoryFile(file);
    if (validationError) throw new Error(validationError);
  }
  const [author, conversation, existing] = await Promise.all([
    getMemoryAuthor(),
    supabase.from("conversation").select("id").single(),
    supabase.from("memories").select("id").eq("id", id).maybeSingle(),
  ]);
  if (existing.error) throw existing.error;
  if (existing.data) return;
  if (!author || conversation.error) throw new Error("Your shared space could not be found.");

  const mediaPath = file ? `${conversation.data.id}/${author}/${id}` : null;
  if (file && mediaPath) {
    const { error: uploadError } = await bucket.upload(mediaPath, file, { upsert: true, contentType: file.type });
    if (uploadError) throw uploadError;
  }

  const { error } = await supabase.from("memories").insert({
    ...fields,
    id,
    conversation_id: conversation.data.id,
    author_id: author,
    media_path: mediaPath,
    media_kind: file ? (file.type.startsWith("video/") ? "video" : "photo") : null,
  });
  if (!error) return;

  // An interrupted response can hide a successful insert. Check before cleaning up.
  const result = await supabase.from("memories").select("id").eq("id", id).maybeSingle();
  if (result.data) return;
  if (!result.error && mediaPath) await bucket.remove([mediaPath]);
  throw error;
}

export async function updateMemory(id: string, fields: MemoryWriteFields) {
  const { error } = await supabase.from("memories").update(fields).eq("id", id).select("id").single();
  if (error) throw error;
}

export async function deleteMemory(memory: Memory) {
  const { error } = await supabase.from("memories").delete().eq("id", memory.id);
  if (error) throw error;
  return memory.media_path ? removeMemoryFile(memory.media_path) : true;
}

export async function removeMemoryFile(path: string) {
  const { error } = await bucket.remove([path]);
  return !error;
}
