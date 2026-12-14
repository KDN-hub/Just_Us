"use client";

import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { ChevronRight, ChevronLeft, Eye, EyeOff } from "lucide-react";
import AuthBackdrop from "@/components/AuthBackdrop";
import { supabase } from "@/lib/supabase";
import { hasCompletedOnboarding, hasLocalPin, isCachedAccount, isReturningDevice, lockApp, loadProfile, takeSignInNotice, wipePrivateLocalStorage } from "@/lib/auth";

const signInInputClass = "w-full rounded-2xl border border-[#3A342E] bg-[#1E1B18] px-4 py-3.5 text-[16px] text-[#F5F0E8] outline-none placeholder:text-[#8A8177] focus:border-[var(--wine)] focus:ring-1 focus:ring-[var(--wine)] autofill:shadow-[inset_0_0_0_1000px_#1E1B18] autofill:[-webkit-text-fill-color:#F5F0E8]";

/**
 * One-time-per-device sign-in. This creates the real Supabase session that the
 * server trusts; the 4-digit PIN afterwards is only a local lock on top of it.
 */
export default function SignIn() {
  const router = useRouter();
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [showPassword, setShowPassword] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [returning, setReturning] = useState(false);

  useEffect(() => {
    setNotice(takeSignInNotice() ?? "");
    setReturning(isReturningDevice());

    // Already signed in on this device? Skip straight on. This runs in the
    // background — the form paints immediately instead of waiting on it.
    supabase.auth.getSession().then(({ data: { session } }) => {
      if (session) router.replace("/login");
    });
  }, [router]);

  async function handleSignIn() {
    if (busy) return;
    if (!email.trim() || !password) {
      setError("Enter your email and password.");
      return;
    }
    setBusy(true);
    setError("");

    const { data: { session }, error: authErr } = await supabase.auth.signInWithPassword({
      email: email.trim(),
      password,
    });

    if (authErr || !session) {
      setError(
        authErr?.message === "Invalid login credentials"
          ? "Wrong email or password."
          : "Couldn't sign in. Check your connection and try again.",
      );
      setBusy(false);
      return;
    }

    if (!isCachedAccount(session)) wipePrivateLocalStorage();
    const profile = await loadProfile({ session });
    if (!profile) {
      await supabase.auth.signOut({ scope: "local" });
      setError("This account isn't linked to Just Us.");
      setBusy(false);
      return;
    }

    lockApp();
    router.replace(hasCompletedOnboarding(session) || hasLocalPin() ? "/login" : "/onboarding/profile");
  }

  return (
    <main className="shell-h relative mx-auto flex w-full max-w-md shrink-0 flex-col overflow-hidden font-sans md:grid md:max-w-6xl md:grid-cols-2 md:gap-6 md:overflow-y-auto md:px-6 md:py-6">
      {!returning && <button
        type="button"
        onClick={() => router.push("/onboarding/welcome")}
        aria-label="Go back"
        className="absolute top-[max(env(safe-area-inset-top,0px),1.5rem)] left-6 z-30 md:left-10 md:top-10 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-gold flex h-11 w-11 items-center justify-center rounded-full bg-[var(--wine)] shadow-[0_4px_12px_rgba(188,21,41,0.35)] hover:scale-105 active:scale-95"
      >
        <ChevronLeft className="h-5 w-5 stroke-[3] text-white mr-[2px]" />
      </button>}

      <AuthBackdrop />

      <div className="relative z-10 flex min-h-0 flex-1 flex-col md:col-start-2 md:mx-auto md:my-auto md:w-full md:max-w-[28rem] md:gap-6 md:px-4 md:py-6">
        <div className="flex flex-1 flex-col items-center justify-center gap-2.5 px-4 text-center md:flex-none md:items-start md:px-0 md:text-left">
          <h1
            className="text-[38px] leading-tight text-[#F5F0E8] font-bold tracking-tight"
            style={{ fontFamily: "var(--font-fraunces), serif" }}
          >
            Sign in to Just Us
          </h1>
          <p
            className="max-w-[340px] text-[16px] leading-relaxed text-[#8A8177] px-2 md:px-0 md:text-cream/70"
          >
            {returning ? "Use your Just Us email and password to sign in." : "Only needed once on each device. After this you'll just use your PIN."}
          </p>
        </div>

        <form
          noValidate
          onSubmit={(event) => { event.preventDefault(); void handleSignIn(); }}
          className="relative flex flex-col gap-3.5 card-glow rounded-t-[36px] bg-[#26221E] px-6 pb-[calc(env(safe-area-inset-bottom,0px)+6rem)] pt-9 shadow-[0_-8px_30px_rgba(0,0,0,0.35)] md:rounded-[28px] md:border md:border-white/10 md:bg-[#18181A]/90 md:p-7 md:shadow-2xl"
        >
          {notice && <p role="status" className="text-[12px] text-[#C9A66B]">{notice}</p>}

          <label htmlFor="signin-email" className="sr-only md:not-sr-only md:-mb-2 md:text-sm md:font-medium md:text-cream">Email</label>
          <input
            id="signin-email"
            type="email"
            inputMode="email"
            autoComplete="email"
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            placeholder="Email"
            className={signInInputClass}
          />
          <label htmlFor="signin-password" className="sr-only md:not-sr-only md:mt-1 md:-mb-2 md:text-sm md:font-medium md:text-cream">Password</label>
          <div className="relative">
            <input
              id="signin-password"
              type={showPassword ? "text" : "password"}
              autoComplete="current-password"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              placeholder="Password"
              className={`${signInInputClass} pr-14 [&::-ms-reveal]:hidden`}
            />
            <button
              type="button"
              aria-label={showPassword ? "Hide password" : "Show password"}
              aria-controls="signin-password"
              onClick={() => setShowPassword((visible) => !visible)}
              className="absolute right-1 top-1/2 flex h-11 w-11 -translate-y-1/2 items-center justify-center rounded-xl text-cream/70 hover:text-cream focus-visible:outline focus-visible:outline-2 focus-visible:outline-gold"
            >
              {showPassword ? <EyeOff aria-hidden="true" size={20} /> : <Eye aria-hidden="true" size={20} />}
            </button>
          </div>

          {error && <p role="alert" className="text-[12px] text-red-400">{error}</p>}

          <div className="mt-6 flex w-full items-center justify-between pl-1 pr-0">
            {/* Progress dots - Step 2 */}
            <div aria-hidden="true" className="flex items-center gap-[6px] md:hidden">
              <span className="h-[6px] w-[6px] rounded-full bg-white/20" />
              <span className="h-[6px] w-[20px] rounded-full bg-[var(--gold)]" />
              <span className="h-[6px] w-[6px] rounded-full bg-white/20" />
              <span className="h-[6px] w-[6px] rounded-full bg-white/20" />
            </div>

            <button
              type="submit"
              disabled={busy}
              className="group flex h-[60px] items-center justify-center gap-4 rounded-full bg-white/[0.82] backdrop-blur-xl border border-white/60 pl-8 pr-2 text-[var(--wine)] shadow-[inset_0_1.5px_2px_rgba(255,255,255,0.85),0_10px_24px_-6px_rgba(188,21,41,0.4)] hover:-translate-y-1.5 hover:scale-[1.03] hover:bg-white/95 hover:border-white/80 hover:shadow-[inset_0_2px_3px_rgba(255,255,255,0.95),0_20px_35px_-8px_rgba(188,21,41,0.55),0_10px_20px_-4px_rgba(0,0,0,0.35)] active:translate-y-0 active:scale-[0.98] disabled:opacity-50 disabled:pointer-events-none md:h-12 md:w-full md:justify-center md:rounded-2xl md:border-0 md:bg-wine md:px-5 md:text-cream md:shadow-none md:hover:translate-y-0 md:hover:scale-100 md:hover:bg-wine-light focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-gold"
            >
              <span className="text-[17px] font-semibold tracking-wide">
                {busy ? "Signing in…" : "Sign in"}
              </span>
              <span aria-hidden="true" className="flex h-11 w-11 shrink-0 items-center justify-center rounded-full bg-white text-wine shadow-[0_4px_12px_rgba(188,21,41,0.35)] group-hover:translate-x-1 md:h-8 md:w-8 md:shadow-none">
                <ChevronRight className="ml-[2px] h-5 w-5 stroke-[3]" />
              </span>
            </button>
          </div>
        </form>
      </div>
    </main>
  );
}
