"use client";

import { useState, useEffect, useCallback, useLayoutEffect, useRef } from "react";
import { useRouter } from "next/navigation";
import Image from "next/image";
import { Lock, Fingerprint, ChevronRight, ChevronLeft } from "lucide-react";
import AuthBackdrop from "@/components/AuthBackdrop";
import { supabase } from "@/lib/supabase";
import PinPad from "@/components/PinPad";
import {
  CONVERSATION_ID,
  cacheTogetherSince,
  dayCountSince,
  hasCompletedOnboarding,
  hasLocalPin,
  loadCachedTogetherSince,
  loadProfile,
  lockApp,
  persistOnboarding,
  setLocalPin,
  setSignInNotice,
  setUnlocked,
  signOutAndWipe,
  verifyLocalPin,
} from "@/lib/auth";
import {
  authenticateBiometrics,
  isBiometricsEnabled,
  isBiometricsSupported,
} from "@/lib/biometrics";

// This page is prerendered on the server, where useLayoutEffect only logs a
// warning; the browser variant runs before paint, which is what we want.
const useIsoLayoutEffect = typeof window !== "undefined" ? useLayoutEffect : useEffect;

function pickGreeting(name: string): string {
  const isNono = name.toLowerCase().includes("nono");
  const nonoGreetings = ["Heyy Cupcake🤍", "Finallyy she is here😩", "My babbyyy🥹", "Heyyy mama ❤️"];
  const myGreetings = ["Hey Bubba🤍", "Finallyy He is here😩", "My babbyyy🥹"];
  const pool = isNono ? nonoGreetings : myGreetings;
  return pool[Math.floor(Math.random() * pool.length)];
}

export default function Login() {
  const router = useRouter();
  const [dayCount, setDayCount] = useState<number | null>(null);
  const [pinError, setPinError] = useState(false);
  const [errorMsg, setErrorMsg] = useState("");
  const [userName, setUserName] = useState("?");
  const [avatarColor, setAvatarColor] = useState("#7A2C3B");
  const [greeting, setGreeting] = useState("");
  const [bioAvailable, setBioAvailable] = useState(false);
  const greetingSeededRef = useRef(false);

  const [showPinPad, setShowPinPad] = useState(false);
  const [creatingPin, setCreatingPin] = useState(false);
  const [firstPin, setFirstPin] = useState("");
  const [destination, setDestination] = useState<"/home" | "/onboarding/together-since" | null>(null);

  // ── Paint from the device cache immediately ────────────────────────────────
  // The screen must never wait on an auth round-trip: name/avatar/greeting and
  // the day counter all come straight off localStorage (written by loadProfile
  // and the calendar on previous visits), so the lock UI is up on the first
  // frame. useLayoutEffect applies it before paint, so there's no flash.
  useIsoLayoutEffect(() => {
    const cachedName = localStorage.getItem("user_name");
    if (cachedName) {
      setUserName(cachedName);
      setAvatarColor(localStorage.getItem("avatar_color") ?? "#7A2C3B");
      setGreeting(pickGreeting(cachedName));
      greetingSeededRef.current = true;
    }
    const cachedDays = dayCountSince(loadCachedTogetherSince());
    if (cachedDays !== null) setDayCount(cachedDays);
  }, []);

  // ── Guard: needs a real session; a device without a PIN must set one first ──
  // The layout paints immediately while the account and device lock are checked.
  useEffect(() => {
    let cancelled = false;
    lockApp();
    (async () => {
      const { data: { session } } = await supabase.auth.getSession();
      if (!session) { if (!cancelled) router.replace("/signin"); return; }
      const profile = await loadProfile({ useCache: true, session });
      if (cancelled) return;
      if (!profile) { router.replace("/signin"); return; }

      const completed = hasCompletedOnboarding(session);
      const hasPin = hasLocalPin();
      if (!completed && !hasPin) { router.replace("/onboarding/profile"); return; }
      if (completed) void persistOnboarding(session);
      setDestination(completed ? "/home" : "/onboarding/together-since");
      if (!hasPin) {
        setCreatingPin(true);
        setShowPinPad(true);
      }

      const name = profile.nickname ?? profile.name;
      setUserName(name);
      setAvatarColor(profile.avatar_color ?? "#7A2C3B");
      if (!greetingSeededRef.current) {
        greetingSeededRef.current = true;
        setGreeting(pickGreeting(name));
      }

      // ── Fetch together_since → day count (cache-first, then revalidate) ──
      const { data } = await supabase
        .from("conversation")
        .select("together_since")
        .eq("id", CONVERSATION_ID)
        .maybeSingle();
      if (cancelled || !data?.together_since) return;
      cacheTogetherSince(data.together_since);
      setDayCount(dayCountSince(data.together_since));
    })();
    return () => { cancelled = true; };
  }, [router]);

  const initial = userName[0]?.toUpperCase() ?? "?";

  const failSignOut = useCallback(
    async (notice: string) => {
      await signOutAndWipe();
      setSignInNotice(notice);
      router.replace("/signin");
    },
    [router],
  );

  // ── Biometrics check & fast-path prompt ──────────────────────────────────
  useEffect(() => {
    if (!isBiometricsEnabled()) return;

    let active = true;
    isBiometricsSupported().then((supported) => {
      if (active && supported) {
        setBioAvailable(true);
      }
    });

    return () => {
      active = false;
    };
  }, []);

  const handleBiometrics = useCallback(async () => {
    if (!destination || creatingPin) return;
    const result = await authenticateBiometrics();
    if (result.ok) {
      setUnlocked();
      router.replace(destination);
      return;
    }
    if (result.error && !result.cancelled) {
      setErrorMsg(result.error);
      setTimeout(() => setErrorMsg(""), 2000);
    }
  }, [creatingPin, destination, router]);

  const handleUnlockClick = () => {
    if (!destination) return;
    if (bioAvailable) {
      handleBiometrics();
    } else {
      setShowPinPad(true);
    }
  };

  // ── PIN verification (local only) ─────────────────────────────────────────
  const handlePinComplete = useCallback(
    async (pin: string) => {
      if (!destination) return;
      if (creatingPin) {
        if (!firstPin) { setFirstPin(pin); return; }
        if (pin !== firstPin) {
          setPinError(true);
          setErrorMsg("PINs do not match. Try again.");
          setTimeout(() => { setPinError(false); setErrorMsg(""); setFirstPin(""); }, 900);
          return;
        }
        await setLocalPin(pin);
        setUnlocked();
        router.replace("/home");
        return;
      }

      const { ok, attemptsLeft } = await verifyLocalPin(pin);

      if (ok) {
        setUnlocked();
        router.replace(destination);
        return;
      }

      if (attemptsLeft === 0) {
        await failSignOut("Too many wrong PINs — please sign in again.");
        return;
      }

      setPinError(true);
      setErrorMsg(
        `Wrong PIN — ${attemptsLeft} ${attemptsLeft === 1 ? "try" : "tries"} left.`,
      );
      setTimeout(() => { setPinError(false); setErrorMsg(""); }, 900);
    },
    [creatingPin, destination, firstPin, router, failSignOut],
  );

  return (
    <main className="shell-h relative mx-auto flex w-full max-w-md shrink-0 flex-col overflow-hidden font-notch md:grid md:max-w-6xl md:grid-cols-2 md:gap-6 md:overflow-y-auto md:px-6 md:py-6">
      {/* Back button */}
      {showPinPad && !creatingPin && (
        <button
          type="button"
          onClick={() => setShowPinPad(false)}
          aria-label="Go back"
          className="absolute top-[max(env(safe-area-inset-top,0px),1.5rem)] left-6 z-30 md:left-10 md:top-10 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-gold flex h-11 w-11 items-center justify-center rounded-full bg-[var(--wine)] shadow-[0_4px_12px_rgba(188,21,41,0.35)] hover:scale-105 active:scale-95"
        >
          <ChevronLeft className="h-5 w-5 stroke-[3] text-white mr-[2px]" />
        </button>
      )}

      <AuthBackdrop />

      {/* Top — together counter */}
      <div className="relative z-10 flex flex-1 flex-col items-center justify-center gap-1 px-4 pt-28 pb-8 md:col-start-1 md:row-start-1 md:items-start md:justify-end md:p-9 lg:p-12">
        <div
          className="text-[52px] font-normal leading-none md:text-[44px] lg:text-[64px] text-[var(--cream)] flex items-center justify-center"
          style={{ fontFamily: "var(--font-fraunces), serif" }}
        >
          <span>
            {dayCount !== null ? `Día ${dayCount}` : "—"}
          </span>

          <div
            aria-hidden
            className="ml-3 flex items-center gap-2"
          >
            <div className="relative h-[38px] w-[38px]">
              <Image src="/images/white_heart_3d.png" alt="White Heart" fill className="object-contain" />
            </div>
            <div className="relative h-[38px] w-[38px]">
              <Image src="/images/locked_with_key_3d.png" alt="Locked" fill className="object-contain" />
            </div>
          </div>
        </div>
      </div>

      {!showPinPad ? (
        <div
          className="relative z-10 flex flex-col items-center gap-6 card-glow rounded-t-[36px] border-t border-white/10 bg-[#18181A]/90 px-6 backdrop-blur-2xl pb-[calc(env(safe-area-inset-bottom,0px)+4rem)] pt-10 shadow-[0_-8px_30px_rgba(0,0,0,0.35)] md:col-start-2 md:mx-auto md:my-auto md:w-full md:max-w-[28rem] md:rounded-[28px] md:border md:px-8 md:py-8 md:row-start-1"
        >
          <div className="flex h-[72px] w-[72px] items-center justify-center rounded-2xl">
            <Lock className="h-[60px] w-[60px] text-[var(--gold)]" strokeWidth={2} />
          </div>

          <h1 className="mt-1 break-words text-center font-notch text-[26px] font-bold tracking-tight text-cream md:text-[32px]">
            {greeting || "Unlock Just Us"}
          </h1>

          <SlideButton onUnlock={handleUnlockClick} />
          <button type="button" onClick={handleUnlockClick} disabled={!destination} className="hidden min-h-12 w-full max-w-xs items-center justify-center gap-3 rounded-2xl bg-wine px-5 py-3 text-base font-semibold text-cream shadow-lg hover:bg-wine-light md:flex focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-gold">
            {bioAvailable ? <Fingerprint className="h-5 w-5" aria-hidden="true" /> : <Lock className="h-5 w-5" aria-hidden="true" />}
            {bioAvailable ? "Unlock with biometrics" : "Enter PIN"}
          </button>

          {errorMsg && (
            <p role="alert" className="text-center text-[15px] text-red-400">{errorMsg}</p>
          )}

          <button
            type="button"
            onClick={() => setShowPinPad(true)}
            disabled={!destination}
            className={`rounded-lg py-3 text-[15px] text-white/70 hover:text-white focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-gold ${bioAvailable ? "" : "md:hidden"}`}
          >
            Use PIN instead
          </button>
        </div>
      ) : (
        <div
          className="relative z-10 flex flex-col items-center gap-5 card-glow rounded-t-[36px] border-t border-white/10 bg-[#18181A]/90 px-6 backdrop-blur-2xl pb-[calc(env(safe-area-inset-bottom,0px)+6rem)] pt-8 shadow-[0_-8px_30px_rgba(0,0,0,0.35)] md:col-start-2 md:mx-auto md:my-auto md:w-full md:max-w-[28rem] md:rounded-[28px] md:border md:px-8 md:py-8 md:row-start-1"
        >
          {/* Avatar */}
          <div
            className="flex h-[52px] w-[52px] items-center justify-center rounded-full text-[18px] font-semibold text-[var(--cream)] shadow-md mt-6 md:mt-0"
            style={{ backgroundColor: avatarColor }}
          >
            {initial}
          </div>

          {creatingPin && <p className="max-w-xs text-center text-sm text-cream/75">Choose a PIN to unlock Just Us on this device.</p>}
          <PinPad
            key={firstPin ? "confirm" : "enter"}
            onComplete={handlePinComplete}
            error={pinError}
            label={creatingPin ? firstPin ? "Confirm your PIN" : "Create a four-digit PIN" : "Enter PIN"}
            keyboardInput
            showBiometric={bioAvailable && !creatingPin}
            onBiometric={handleBiometrics}
          />

          {errorMsg && (
            <p role="alert" className="text-center text-[14px] text-red-400">{errorMsg}</p>
          )}

          {!creatingPin && <button
            type="button"
            onClick={() => void failSignOut("Sign in to choose a new PIN for this device.")}
            className="text-[14px] text-white/60 underline-offset-2 active:underline hover:text-white"
          >
            Forgot PIN?
          </button>}
        </div>
      )}
    </main>
  );
}

function SlideButton({ onUnlock }: { onUnlock: () => void }) {
  const containerWidth = 260;
  const knobWidth = 48; 
  const maxDrag = containerWidth - knobWidth - 16; 

  // Pointer-event drag instead of framer-motion: the knob and label are moved
  // by writing their styles directly (no React re-render per move), and the
  // snap animations are plain CSS transitions on transform/opacity.
  const knobRef = useRef<HTMLDivElement>(null);
  const labelRef = useRef<HTMLDivElement>(null);
  const dragStateRef = useRef<{ pointerId: number; startX: number; startOffset: number } | null>(null);
  const offsetRef = useRef(0);

  const applyOffset = useCallback((offset: number, transition: string) => {
    offsetRef.current = offset;
    const knob = knobRef.current;
    if (knob) {
      knob.style.transition = transition;
      knob.style.transform = `translateX(${offset}px)`;
    }
    const label = labelRef.current;
    if (label) {
      label.style.opacity = String(Math.max(0, 1 - offset / (maxDrag * 0.5)));
    }
  }, [maxDrag]);

  const handlePointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    dragStateRef.current = {
      pointerId: e.pointerId,
      startX: e.clientX,
      startOffset: offsetRef.current,
    };
    e.currentTarget.setPointerCapture(e.pointerId);
    // Kill any in-flight snap so the knob tracks the finger exactly.
    applyOffset(offsetRef.current, "none");
  };

  const handlePointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    const drag = dragStateRef.current;
    if (!drag || e.pointerId !== drag.pointerId) return;
    const next = Math.min(maxDrag, Math.max(0, drag.startOffset + (e.clientX - drag.startX)));
    applyOffset(next, "none");
  };

  const handlePointerUp = (e: React.PointerEvent<HTMLDivElement>) => {
    const drag = dragStateRef.current;
    if (!drag || e.pointerId !== drag.pointerId) return;
    dragStateRef.current = null;

    if (offsetRef.current > maxDrag * 0.65) {
      // Fire functional unlock immediately
      onUnlock();
      // Zip to the very end instantly
      applyOffset(maxDrag, "transform 0.05s linear");
      // Whip back to the start smoothly but very fast
      window.setTimeout(() => applyOffset(0, "transform 0.15s cubic-bezier(0.32, 0.72, 0, 1)"), 60);
    } else {
      // Return to start if let go early
      applyOffset(0, "transform 0.15s cubic-bezier(0.32, 0.72, 0, 1)");
    }
  };

  return (
    <div className="relative mt-4 flex h-[64px] w-[260px] items-center rounded-full bg-white/[0.85] backdrop-blur-xl md:hidden border border-white/60 p-2 shadow-[inset_0_1.5px_2px_rgba(255,255,255,0.85),0_10px_24px_-6px_rgba(188,21,41,0.4)] overflow-hidden">
      <div
        ref={labelRef}
        className="absolute inset-0 z-0 flex items-center justify-center pl-6 pointer-events-none"
      >
        <span className="text-[17px] font-semibold tracking-wide text-[var(--wine)]">
          Slide to unlock
        </span>
      </div>

      <div
        ref={knobRef}
        onPointerDown={handlePointerDown}
        onPointerMove={handlePointerMove}
        onPointerUp={handlePointerUp}
        onPointerCancel={handlePointerUp}
        className="relative z-10 flex h-[48px] w-[48px] cursor-grab active:cursor-grabbing touch-none select-none items-center justify-center rounded-full bg-[var(--wine)] shadow-[0_4px_12px_rgba(188,21,41,0.35)]"
      >
        <ChevronRight className="h-6 w-6 stroke-[3] text-white ml-[2px]" />
      </div>
    </div>
  );
}
