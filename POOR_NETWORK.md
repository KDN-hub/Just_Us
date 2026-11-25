# Just Us — poor-network behaviour

This document describes what changed for slow, flaky, high-latency, data-limited and
offline connections, how delivery is recovered, what is measured versus estimated, and
how to test it on a phone and on desktop.

It does **not** claim that voice/video calls are reliable on a bad network. Calls are
still browser WebRTC between two peers; see [Call limitations](#7-call-limitations).

---

## 1. Sending a message offline

The UI is still local-first. A send never waits for the network:

1. The bubble is written to IndexedDB (Dexie, database `just-us`) with the **client-generated
   UUID as the primary key**.
2. The message ID is added to the `outbox` table in the same local database.
3. The bubble renders immediately from Dexie (via `useLiveQuery`).
4. A background drain tries `messages.upsert(..., { ignoreDuplicates: true })`.
5. If the socket/API is down, the entry stays in the outbox and retries with capped
   exponential backoff + jitter. Nothing is silently dropped.
6. The server timestamp replaces the local timestamp once Postgres accepts the row.

Because the UUID is already the Postgres primary key, retrying cannot create a second
message. A duplicate-key response (`23505`) is treated as "the earlier attempt succeeded".
The same rule is used for media object names (see section 3).

### Status shown in the bubble

| Local state | UI | Meaning |
| --- | --- | --- |
| `pending` | clock | Saved on this device; waiting to send or retry |
| `uploading` | clock + upload banner/preview | Media is still being transferred to Storage |
| `sent` / `delivered` / `read` | ticks | Accepted by Postgres and updated by the existing receipt flow |
| automatic retry | rotating icon | Saved; a retry is already scheduled |
| `failed` | red retry icon (tap) | A real attempt failed permanently, or unknown errors exhausted the retry limit |

Statuses never move backwards locally. A stale retry cannot downgrade a message that a
realtime echo or the server already marked sent/delivered/read.

### Error policy

- Transport errors, timeouts, 5xx, 408 and 429 stay retryable.
- Auth errors back off up to five minutes so a token refresh can fix them.
- Schema/permission/validation errors (including RLS `42501` and Storage policy denials)
  become permanent and wait for a manual tap. They are not discarded.
- Unknown errors are retried up to eight attempts, then shown as failed with manual retry.
- If the local database itself refuses a write (for example device storage full), the
  composer restores the text and shows an error instead of clearing the user's words.

---

## 2. Reconnect and resync

`navigator.onLine` is treated as a hint only. A phone can be on Wi-Fi with no internet,
and Supabase can be unreachable while other sites work.

- **Backend probe**: a tiny authorized single-row query checks whether the API really
  answers. It has an 8-second timeout, is rate-limited to once per 20 seconds, and is
  never run on a render path.
- **Signals**: `online`, `offline`, `visibilitychange`, bfcache `pageshow`, Realtime socket
  status, and a 120-second safety sync while the tab is open and visible.
- **Realtime**: channel joins get a 25-second watchdog. Reconnects use 1–30-second
  exponential backoff with jitter. A reconnect drains the outbox and resumes uploads
  before doing a resync.
- **Sync**: first run on a device pulls the newest 25 messages. Later runs refresh that
  25-row window (to catch missed receipts), then pull from a cursor in batches of 500
  rows. There is no full-history refetch on every reconnect.
- **Timeouts**: REST reads abort after 15 seconds. An aborted/failed older-history page
  does **not** disable pagination permanently; the next scroll/reconnect can try again.
- **Pagination**: scrolling up fetches 50 older rows at a time, starting from the oldest
  **server-confirmed** local row. Local-only pending rows cannot poison the cursor.
- **Header**: "No network" when the browser is offline; "Connecting…" when the backend or
  socket is being re-established; the normal online/last-seen text otherwise.

---

## 3. Media uploads

Media is written locally before any network work:

1. Images are downscaled/re-encoded on the device when possible.
2. The blob, caption, original name, MIME type and deterministic Storage name are stored
   in the Dexie `uploads` table.
3. An optimistic bubble shows the local blob preview and the caption, even offline.
4. The background queue uploads with byte progress (XHR), then swaps the local
   `UPLOAD:<id>` marker for the public Storage URL in one IndexedDB transaction.
5. That same transaction queues the real message for the normal outbox send.

Object names are deterministic (`<messageId>.<ext>`) and uploads use upsert. A retry
therefore overwrites the same object rather than creating orphan copies. If the XHR path
fails for transport/CORS reasons, it falls back once to the official `supabase-js`
upload with the same name.

- Upload retries: 3-second base, up to 2 minutes, jittered; 120-second transfer timeout.
- Progress/failure is shown in an unobtrusive banner above the composer and in the bubble.
- Failed media and failed text both expose a tap-to-retry action.
- Closing the app, refreshing, or losing the network does not lose the attachment: it is
  resumed from IndexedDB on the next open/online event.
- A pending upload is excluded from media "decks" so it cannot bypass the local preview.
- If the upload succeeds but the app dies immediately afterwards, the URL swap, local-blob
  deletion and outbox enqueue are one IndexedDB transaction, so they cannot be separated.

Image budgets (best effort; animated GIF/SVG are left untouched):

| Connection hint | Max dimension | Quality |
| --- | --- | --- |
| `saveData` or `slow-2g`/`2g` | 1280 px | 0.70 |
| `3g` | 1600 px | 0.78 |
| anything else / unknown | 2048 px | 0.82 |

The original file is kept when compression fails or would make the file larger, or when
it is already small and does not need resizing.

---

## 4. Service worker, offline shell and privacy

- The service worker precaches the **versioned app shell** (hashed JS/CSS, icons, offline
  page, fonts). It never caches chat messages in the app shell.
- Supabase hosts and paths (`/rest/`, `/auth/`, `/storage/`, `/realtime/`) plus `/api/` are
  forced to `NetworkOnly` **before** next-pwa's generic image/audio/video/cross-origin
  rules. Private API JSON and Storage media do not enter CacheStorage.
- Page documents use `NetworkFirst` with a 5-second timeout and fall back to `/offline`
  when a route was never cached.
- Sign-out clears Dexie, all pending upload blobs, owner metadata, per-user local storage
  keys and private Runtime caches. The versioned precache (code only) is kept so the app
  can still start.
- Local data is bound to the app user ID. If a different user opens the app on the same
  origin, the cached database is wiped before any chat UI renders.
- The PWA is disabled in `npm run dev`; test offline/service-worker behaviour with a
  production build (`npm run build`, then `npm start`).
- `skipWaiting` and `clientsClaim` are enabled. `components/DeployReload.tsx` asks for an
  update on each open and reloads once when a newly deployed worker takes over an
  already-controlled page. First installs do not reload.

Without a service-worker background-sync API, queued sends/uploads resume when the app is
opened, brought to the foreground, or fires an online event. iOS can suspend a backgrounded
PWA completely, so "background delivery" is not guaranteed; opening the app always resumes.

---

## 5. Data usage — clearly labelled estimates

These are **engineering estimates** based on the configured limits, not measurements from
production traffic. Real savings depend on photo size, history length and usage.

| Area | Mechanism | Estimate / bound | Confidence |
| --- | --- | --- | --- |
| First open on a new device | newest 25 messages, not full history | Depends on history; large archives can save 90%+ on the initial pull | Rough estimate |
| Reconnect / foreground | 25-row receipt window + cursor delta, 500 rows per batch | No full-history refetch; backlog is downloaded once | Structural |
| Phone photo send | 1280–2048 px, WebP q0.70–0.82 | Typical 3–8 MB camera photo → roughly 100–500 KB; often 70–95% smaller | Rough estimate |
| Data-saver / 2G | 1280 px q0.70 | Smaller than the normal budget on every processed image | Structural |
| Received media | images `loading="lazy"`, audio `preload="none"`, video `preload="metadata"` | Full audio/video is not fetched until needed; metadata is small | Structural |
| Failed media retry | deterministic object name + upsert | No duplicate Storage object; if a response is lost after bytes were accepted, one re-upload may still happen | Structural |
| Reconnect bursts | capped backoff + jitter, one 120 s safety sync | Prevents tight retry loops and repeated full resyncs | Structural |
| Service-worker install | two ~1.5 MB unreferenced images and `test.html` excluded | **3.09 MB less** precached on first install (exact from the files in `public/`) | Measured from files |

How to measure honestly on a real test: Chrome DevTools → Network → disable cache → record,
then send the same photo/short message under "Slow 3G" and compare transferred bytes before
and after this change. Record results separately for cold install, warm open, offline
resume and reconnect.

---

## 6. What is not stored or sent

- The service worker does not cache private Supabase responses or media.
- The four-digit PIN is still a local hash; it is never sent to the server. It is an app
  lock, not encryption: anyone with the unlocked device/browser profile can read the
  IndexedDB cache.
- Chat messages are stored locally in IndexedDB in plaintext (protected by the device OS,
  browser profile and origin isolation, not application-level encryption). Sign-out wipes
  them.
- The existing `chat_media` bucket policy was preserved; this change did not add a private
  bucket/RLS migration or signed-URL rewrite. Media URLs therefore remain public-by-URL in
  this build, even though they are excluded from the service-worker caches. If media must
  be private at rest, that is a separate Storage-policy/migration task.
- No new npm dependencies or Postgres migrations/tables were added. The only local schema
  change is the Dexie v2 `uploads` store; existing IndexedDB rows are preserved.

---

## 7. Call limitations

Calls are still peer-to-peer WebRTC with Supabase Realtime broadcast signalling. There is
no SFU/media server in this build.

What improved:

- ICE restart is attempted on `disconnected`/`failed`, every 5 seconds, for a 20-second
  grace period before giving up.
- On returning to the page, stale `disconnected`/`failed` peer connections ask the engine
  to recover.
- Signalling channel reopen is bounded (10 attempts), so a dead link does not loop forever.
- Stats are sampled every 5 seconds. Packet loss is measured per interval, not from the
  lifetime counter. Sustained poor quality drops the video sender to about 300 kbps and
  15 fps; sustained recovery restores the normal ladder.
- Leaving the call screen/app does not instantly hang up when the page is kept in the
  browser's back/forward cache: a 90-second grace period allows a quick app switch. A
  real tab close/reload, which cannot keep a timer alive, still sends a best-effort hangup
  immediately.
- TURN credentials are fetched from `/api/turn` when configured, with public STUN as the
  fallback.

What can still fail, and is not claimed to work:

- A hard handover (Wi-Fi → mobile data) can break the media path. ICE restart may recover
  it within ~20 seconds; it may also fail, especially behind carrier-grade NAT without a
  working TURN relay.
- Severe loss, very high latency, or a sleeping phone cannot be fixed in the application.
  Audio can stutter; video may freeze or drop; the call can end.
- The browser controls jitter buffering, codecs, FEC and audio processing. The app only
  observes `getStats()` and changes sender bitrate/frame rate.
- If the page is killed/closed, the final hangup and call-log update are best effort. The
  partner may see frozen media until ICE fails or the ring/call timeout fires. The caller's
  call-log row may be missing or left in an earlier state if the network is down at the end
  of the call.
- Calls require signalling connectivity. There are no offline calls.

---

## 8. Automated checks (actual results)

Run from the repository root:

```powershell
npm test
npx tsc --noEmit
npm run lint
npm run build
```

Latest results on this working tree:

- `npm test` — **18 tests passed, 0 failed** (message status/backoff, image fitting/budgets,
  call-quality calculations). Node prints a harmless `MODULE_TYPELESS_PACKAGE_JSON`
  warning because the test files are TypeScript ESM.
- `npx tsc --noEmit` — **passed**, no errors.
- `npm run lint` — **warnings only**, no errors. The pre-existing hook dependency warning in
  `app/chat/page.tsx`, `<img>` optimisation warnings, and the settings-page `alt` warning
  remain.
- `npm run build` — **passed**; service worker regenerated at `public/sw.js`. The generated
  worker contains the Supabase/API `NetworkOnly` rule ahead of the default caching rules.

---

## 9. Manual poor-network test plan

Use two browser profiles (or desktop + phone) signed in as the two people.

### Desktop: Chrome/Edge DevTools

1. Production build only:
   ```powershell
   npm run build
   npm start
   ```
   Open the local production URL and verify the service worker is active
   (Application → Service Workers).
2. **Offline text queue** — Network → Offline. Send 3 messages. Each bubble must appear
   immediately with a clock. Reload while still offline: the bubbles must still be there.
3. Go Online. All three must send **once**, in order, and the clock must become ticks.
   Check the other profile: exactly one copy of each.
4. **Flaky sends** — Network → Slow 3G, then toggle Offline/Online repeatedly while sending.
   Use DevTools "Block request URL" on `*/rest/v1/messages*` for a few seconds, then unblock.
   No duplicate bubbles on either side; the sender should show clock/retry, never a
   silently disappeared message.
5. **Reconnect** — Offline for 30–60 seconds, then Online. The header may briefly show
   "Connecting…" while the backend/socket is re-established; the 120-second safety sync
   must also catch messages if realtime was killed without any event (test by sleeping the
   laptop or disabling the network at the OS level).
6. **History** — scroll to the top under Slow 3G. Verify 50-at-a-time loading. Go offline
   during a page fetch: pagination must not claim there is no more history. Reconnect and
   scroll again; older rows load.
7. **Media offline** — Offline, attach a photo with a caption. The local preview and
   caption must appear. Reload offline: still there. Go Online: progress banner advances,
   then exactly one Storage object/message arrives. Throttle to Slow 3G and reload mid
   upload; the upload must resume, not disappear.
8. **Failed upload** — block `*/storage/v1/object/*` temporarily. The bubble/banner must show
   failure and a retry action. Unblock, tap retry, verify one successful upload.
9. **Privacy/caches** — Application → Cache Storage. Confirm there are no Supabase/API
   response entries. Sign out; check that Dexie `just-us` and private runtime caches are
   gone, then sign in as the other account and confirm no previous messages appear.
10. **Offline shell** — after visiting chat once, go Offline and open/reload `/chat`. The
    app shell must load and render whatever is already in IndexedDB. A never-visited route
    should show `/offline`.

### Phone: real poor network

1. Install/open the production PWA; send messages and a photo on Wi-Fi, then turn mobile
   data/Wi-Fi off (airplane mode) and send several messages. They must remain after killing
   and reopening the app.
2. Move through a dead zone (lift/elevator/basement) while a media upload is in progress.
   On return, the queue should resume automatically; reopen the app if the OS suspended it.
3. Background the PWA for 1–2 minutes, reopen it: queued sends should drain and new messages
   should appear. Do not expect reliable delivery while the OS has frozen the PWA.
4. On Android, try the emulator's network speed/latency controls. On iPhone, use the
   Developer menu's Network Link Conditioner if available; otherwise manually toggle
   airplane mode and Wi-Fi/cellular.
5. Test a voice call on Wi-Fi → cellular handover and during heavy throttling. Record
   whether audio recovers within ~20 seconds. It may fail; that is expected with a P2P
   WebRTC design and no SFU.

### What to record

- Message count on both sides (must be exactly one per send).
- Time from going online to the tick/status change.
- Whether a reload/kill lost any queued text or media.
- Upload bytes/progress and whether Storage has one object per media message.
- Any call state, recovery time, and whether TURN was configured (`/api/turn`).

---

## 10. Known limitations

- Local persistence depends on the browser keeping IndexedDB. Storage is requested to be
  persistent, but browsers may still evict data under extreme pressure; clearing site data
  or signing out removes it.
- Background delivery is not guaranteed on iOS or under aggressive Android battery savers.
  Opening/foregrounding the app is the reliable resume point.
- This build binds the cached profile to the current Supabase Auth account. On the first
  launch after upgrading from a build without `auth_user_id`, that cache is deliberately not
  trusted and must be revalidated online once. After that, a matching cache opens offline.
- The outbox/media queue are client-side. There is no server-side retry worker.
- A permanently failed Storage upload keeps its local blob until retried; there is no
  automatic orphan-object cleanup after a response is lost.
- The media bucket remains public-by-URL as described above.
- Calls remain best-effort P2P WebRTC and can fail on hostile networks even with TURN.
- `skipWaiting` is enabled: a newly deployed service worker may activate while an old tab
  is open. Hashed Next chunks prevent most stale-chunk problems, but a reload is the safe
  way to finish an update.
