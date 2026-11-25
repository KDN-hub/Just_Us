// ============================================================
//  Just Us — PWA helpers (Phase 4)
//
//  requestPersistentStorage(): asks the browser to make this
//  origin's storage (IndexedDB = every message we hold) exempt
//  from automatic eviction. Chrome grants it silently for
//  installed/engaged PWAs; elsewhere the browser may ignore it
//  and that is fine — Dexie keeps working either way.
// ============================================================

export async function requestPersistentStorage(): Promise<boolean> {
  try {
    if (typeof navigator === "undefined" || !navigator.storage?.persist) return false;
    if (await navigator.storage.persisted()) return true;
    const granted = await navigator.storage.persist();
    if (granted) console.info("[pwa] persistent storage granted");
    return granted;
  } catch {
    return false;
  }
}

// Runtime cache names created by next-pwa/workbox. The precache is deliberately
// kept: it contains the versioned app shell (hashed JS/CSS), never chat data.
const PRIVATE_RUNTIME_CACHES = new Set([
  "pages",
  "pages-rsc",
  "pages-rsc-prefetch",
  "start-url",
  "others",
  "cross-origin",
  "static-image-assets",
  "next-image",
  "static-data-assets",
  "static-video-assets",
  "static-audio-assets",
  "static-media-assets",
  "static-font-assets",
  "static-style-assets",
  "static-js-assets",
  "apis",
  "next-data",
]);

/**
 * Sign-out cleanup. Runtime caches could contain private media/API responses
 * from before the PWA config learned to exclude Supabase; drop them so the next
 * account cannot read them. The versioned app-shell precache stays.
 */
export async function clearPrivateCaches(): Promise<void> {
  if (typeof caches === "undefined") return;
  const names = await caches.keys();
  await Promise.all(
    names
      .filter((name) => PRIVATE_RUNTIME_CACHES.has(name) || /cross-origin|supabase/i.test(name))
      .map((name) => caches.delete(name)),
  );
}
