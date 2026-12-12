import type { Session } from "@supabase/supabase-js";
import { supabase } from "@/lib/supabase";

/**
 * Auth model
 * ──────────
 *  • Real identity = a Supabase Auth session (email + password, entered once per device).
 *    The server (RLS) trusts only this.
 *  • The 4-digit PIN is a LOCAL app lock. Its hash lives only in this device's
 *    localStorage and is never sent anywhere. 5 wrong tries sign the device out.
 *  • "Unlocked" lives in sessionStorage, so the PIN is asked again each time the app
 *    (tab / installed PWA) is opened.
 */

export const CONVERSATION_ID = "c0000000-0000-0000-0000-000000000003";
export const MAX_PIN_ATTEMPTS = 5;

const PIN_HASH_KEY  = "pin_lock_hash";
const PIN_FAILS_KEY = "pin_lock_fails";
const UNLOCKED_KEY  = "app_unlocked";
const NOTICE_KEY    = "signin_notice";
const SETUP_KEY = "setup_complete";
const RETURNING_DEVICE_KEY = "just_us_returning_device";
// Which Supabase Auth account the cached profile belongs to. Without this a
// second account signing in on the same device could read the first user's
// cached app user id.
const AUTH_USER_KEY = "auth_user_id";
// Cached so the login screen can show "Día N" on the first frame; wiped on sign-out.
const TOGETHER_SINCE_KEY = "together_since";

export interface AppProfile {
  id: string;
  name: string;
  nickname: string | null;
  avatar_color: string | null;
}

// ─── Local PIN lock ───────────────────────────────────────────────────────────

async function hashPin(pin: string): Promise<string> {
  const encoder = new TextEncoder();
  const data = encoder.encode(pin);
  const hashBuffer = await crypto.subtle.digest("SHA-256", data);
  const hashArray = Array.from(new Uint8Array(hashBuffer));
  return "sha256:" + hashArray.map((b) => b.toString(16).padStart(2, "0")).join("");
}

export const hasLocalPin = (): boolean =>
  typeof window !== "undefined" && !!localStorage.getItem(PIN_HASH_KEY);

export function clearLocalPin(): void {
  localStorage.removeItem(PIN_HASH_KEY);
  localStorage.removeItem(PIN_FAILS_KEY);
}

export async function setLocalPin(pin: string): Promise<void> {
  localStorage.setItem(PIN_HASH_KEY, await hashPin(pin));
  localStorage.removeItem(PIN_FAILS_KEY);
}

/** Checks the PIN and tracks failed attempts. Migrates legacy bcrypt hashes to SHA-256 on success. */
export async function verifyLocalPin(
  pin: string,
): Promise<{ ok: boolean; attemptsLeft: number }> {
  const storedHash = localStorage.getItem(PIN_HASH_KEY);
  if (!storedHash) return { ok: false, attemptsLeft: 0 };

  let isMatch = false;

  if (storedHash.startsWith("sha256:")) {
    const currentHash = await hashPin(pin);
    isMatch = currentHash === storedHash;
  } else {
    // Legacy bcrypt hash fallback - loaded dynamically only when needed
    const bcrypt = (await import("bcryptjs")).default;
    isMatch = await bcrypt.compare(pin, storedHash);
    if (isMatch) {
      // Migrate to fast hash immediately so subsequent logins are instant
      localStorage.setItem(PIN_HASH_KEY, await hashPin(pin));
    }
  }

  if (isMatch) {
    localStorage.removeItem(PIN_FAILS_KEY);
    return { ok: true, attemptsLeft: MAX_PIN_ATTEMPTS };
  }

  const fails = Number(localStorage.getItem(PIN_FAILS_KEY) ?? "0") + 1;
  localStorage.setItem(PIN_FAILS_KEY, String(fails));
  return { ok: false, attemptsLeft: Math.max(0, MAX_PIN_ATTEMPTS - fails) };
}

export const isUnlocked = (): boolean =>
  typeof window !== "undefined" && sessionStorage.getItem(UNLOCKED_KEY) === "1";
export const setUnlocked = (): void => sessionStorage.setItem(UNLOCKED_KEY, "1");
export const lockApp = (): void => sessionStorage.removeItem(UNLOCKED_KEY);

// ─── Notices shown on the sign-in screen (e.g. "too many wrong PINs") ─────────

export const setSignInNotice = (msg: string): void => sessionStorage.setItem(NOTICE_KEY, msg);
export function takeSignInNotice(): string | null {
  const msg = sessionStorage.getItem(NOTICE_KEY);
  if (msg) sessionStorage.removeItem(NOTICE_KEY);
  return msg;
}

// ─── Profile (maps the Auth account → the app's users row) ───────────────────

function cacheProfile(p: AppProfile, authUserId: string) {
  localStorage.setItem("user_id", p.id);
  localStorage.setItem("user_name", p.nickname ?? p.name);
  localStorage.setItem("avatar_color", p.avatar_color ?? "#7A2C3B");
  localStorage.setItem(AUTH_USER_KEY, authUserId);
}

/**
 * Loads the signed-in user's `users` row and caches it in localStorage, which the
 * chat/call pages read synchronously. The cache is only a convenience — the server
 * enforces identity from the session, so editing it can't grant access.
 */
export async function loadProfile(
  opts: { useCache?: boolean; session?: Session | null } = {},
): Promise<AppProfile | null> {
  // Callers that already hold a session pass it in to avoid a duplicate auth round-trip.
  const session = opts.session !== undefined
    ? opts.session
    : (await supabase.auth.getSession()).data.session;
  if (!session) return null;

  if (
    opts.useCache &&
    localStorage.getItem("user_id") &&
    isCachedAccount(session)
  ) {
    return {
      id: localStorage.getItem("user_id")!,
      name: localStorage.getItem("user_name") ?? "",
      nickname: localStorage.getItem("user_name"),
      avatar_color: localStorage.getItem("avatar_color"),
    };
  }

  if (opts.useCache && localStorage.getItem("user_id")) {
    // The cached profile belongs to another (or unverified) Auth account.
    // Never render it; fall through to the server.
    lockApp();
    wipePrivateLocalStorage();
  }

  const { data, error } = await supabase
    .from("users")
    .select("id, name, nickname, avatar_color")
    .eq("auth_id", session.user.id)
    .maybeSingle();

  if (error) console.error("[auth] could not load profile:", error.message);
  if (!data) return null;

  cacheProfile(data as AppProfile, session.user.id);
  return data as AppProfile;
}

export function isCachedAccount(session: Session): boolean {
  return localStorage.getItem(AUTH_USER_KEY) === session.user.id;
}

export function isReturningDevice(): boolean {
  return localStorage.getItem(RETURNING_DEVICE_KEY) === "true" || hasCompletedSetupHere();
}

export function hasCompletedSetupHere(): boolean {
  return localStorage.getItem(SETUP_KEY) === "true";
}

export function hasCompletedOnboarding(session: Session): boolean {
  return session.user.user_metadata?.just_us_onboarded === true ||
    (isCachedAccount(session) && hasCompletedSetupHere());
}

export function markSetupComplete(): void {
  localStorage.setItem(SETUP_KEY, "true");
  localStorage.setItem(RETURNING_DEVICE_KEY, "true");
}

/** Account metadata lets the user skip onboarding after signing in on another device. */
export async function persistOnboarding(currentSession?: Session): Promise<void> {
  const session = currentSession ?? (await supabase.auth.getSession()).data.session;
  if (!session || !isCachedAccount(session)) return;
  markSetupComplete();
  if (session.user.user_metadata?.just_us_onboarded === true) return;
  const { error } = await supabase.auth.updateUser({ data: { just_us_onboarded: true } });
  if (error) console.warn("[auth] could not save onboarding completion:", error.message);
}

// ─── together_since cache (login screen day counter) ─────────────────────────

/**
 * Caches the relationship start date so the login screen can render "Día N"
 * on its first frame instead of waiting on a network round-trip. Wiped on
 * sign-out (see signOutAndWipe), so an account switch can't show a stale date.
 */
export function cacheTogetherSince(iso: string): void {
  localStorage.setItem(TOGETHER_SINCE_KEY, iso);
}
export function loadCachedTogetherSince(): string | null {
  return localStorage.getItem(TOGETHER_SINCE_KEY);
}
/** Days elapsed since `iso`, or null if it isn't a valid date. */
export function dayCountSince(iso: string | null): number | null {
  if (!iso) return null;
  const t = new Date(iso).getTime();
  if (Number.isNaN(t)) return null;
  return Math.floor((Date.now() - t) / 86_400_000);
}

// ─── Sign out ─────────────────────────────────────────────────────────────────

/** Removes every per-account key this device cached. Safe to call more than once. */
export function wipePrivateLocalStorage(): void {
  // Retain only a device-level hint for the sign-in entry point.
  if (hasCompletedSetupHere()) localStorage.setItem(RETURNING_DEVICE_KEY, "true");
  [
    PIN_HASH_KEY, PIN_FAILS_KEY,
    "biometric_enabled", "biometric_credential_id",
    "user_id", "user_name", "avatar_color", AUTH_USER_KEY, SETUP_KEY, "my_id",
    "partner_id", "partner_name", "partner_color",
    "my_avatar", "partner_avatar", "fav_media", "chat_wallpaper",
    "just_us_custom_sticker_packs", "just_us_recent_stickers", "just_us_fav_stickers",
    TOGETHER_SINCE_KEY,
  ].forEach((k) => localStorage.removeItem(k));

  // `deleted_for_me_<userId>` is per-account; remove every variant.
  for (let i = localStorage.length - 1; i >= 0; i -= 1) {
    const key = localStorage.key(i);
    if (key?.startsWith("deleted_for_me_")) localStorage.removeItem(key);
  }
}

/** Signs THIS device out (the partner's device is unaffected) and wipes local state. */
export async function signOutAndWipe(): Promise<void> {
  lockApp();
  if (hasCompletedSetupHere()) await persistOnboarding();
  await supabase.auth.signOut({ scope: "local" });

  // Wipe the private cache too: Dexie (messages/outbox/uploads), signed media
  // metadata in CacheStorage, and per-user UI state. A later account on this
  // device must never inherit the previous person's conversation.
  //
  // These are dynamically imported so `lib/auth` (used by /login, /signin and
  // onboarding) does not pull Dexie into the public pages' first load.
  try {
    const { clearLocalData } = await import("@/lib/db");
    await clearLocalData();
  } catch (error) {
    console.warn("[auth] could not clear local database:", error);
  }
  try {
    const { clearPrivateCaches } = await import("@/lib/pwa");
    await clearPrivateCaches();
  } catch (error) {
    console.warn("[auth] could not clear runtime caches:", error);
  }
  try {
    const { clearAllUploads } = await import("@/lib/uploadProgress");
    clearAllUploads();
  } catch (error) {
    console.warn("[auth] could not clear upload progress:", error);
  }
  wipePrivateLocalStorage();
}
