"use client";

import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { supabase } from "@/lib/supabase";
import { hasCompletedOnboarding, hasLocalPin, isUnlocked, loadProfile, lockApp, markSetupComplete, wipePrivateLocalStorage } from "@/lib/auth";
import { clearLocalData, ensureLocalDataOwner } from "@/lib/db";
import { clearPrivateCaches } from "@/lib/pwa";
import { clearAllUploads } from "@/lib/uploadProgress";

// Remembered for the lifetime of this page session (cleared on sign-out/full reload),
// so AuthGate can paint an already-verified gated screen immediately instead of
// waiting on a fresh getSession()/loadProfile() round-trip on every remount.
let sessionVerified = false;

/**
 * Wraps every protected page. Children only mount once there is a real Supabase
 * session, a local PIN has been set up AND the app has been unlocked this session,
 * so pages can safely read the cached profile from localStorage on first render.
 */
export default function AuthGate({ children }: { children: React.ReactNode }) {
  const router = useRouter();
  // Seeded from the previous successful verification for this browser session, so
  // re-entering a gated route (Profile's settings/layout.tsx remounts this on every
  // tap) renders children on the first frame instead of behind a blank gradient.
  // The full check below still runs on every mount — it just no longer blocks the
  // first paint, and any failure redirects exactly as before.
  const [ready, setReady] = useState(() => sessionVerified && isUnlocked());

  useEffect(() => {
    let cancelled = false;

    (async () => {
      const { data: { session } } = await supabase.auth.getSession();
      if (cancelled) return;
      if (!session) { sessionVerified = false; setReady(false); router.replace("/signin"); return; }

      const profile = await loadProfile({ useCache: true, session });
      if (cancelled) return;
      if (!profile) { sessionVerified = false; setReady(false); router.replace("/signin"); return; }

      if (!hasLocalPin() || !isUnlocked() || !hasCompletedOnboarding(session)) {
        sessionVerified = false;
        setReady(false);
        router.replace("/login");
        return;
      }

      // The Dexie cache is per-person. If this device last belonged to a
      // different app user, wipe it before any chat screen can render.
      try {
        await ensureLocalDataOwner(profile.id);
      } catch (error) {
        console.warn("[auth] local cache ownership check failed:", error);
      }
      if (cancelled) return;

      markSetupComplete();
      sessionVerified = true;
      setReady(true);
    })();

    // Signed out elsewhere (or refresh token revoked) → back to sign-in
    const { data: sub } = supabase.auth.onAuthStateChange((event) => {
      if (event === "SIGNED_OUT") {
        cancelled = true;
        sessionVerified = false;
        setReady(false);
        // A session revoked server-side never went through signOutAndWipe.
        lockApp();
        void clearLocalData().catch(() => {});
        void clearPrivateCaches().catch(() => {});
        wipePrivateLocalStorage();
        clearAllUploads();
        router.replace("/signin");
      }
    });

    return () => {
      cancelled = true;
      sub.subscription.unsubscribe();
    };
  }, [router]);

  // Transparent on purpose: the fixed .gradient-backdrop in the root layout
  // paints the page-wide gradient this placeholder just fills while auth is
  // still verifying (painting its own would double-scale it on wide devices).
  if (!ready) return <div className="shell-h" />;
  return <>{children}</>;
}
