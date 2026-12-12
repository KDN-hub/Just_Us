"use client";

import { useEffect } from "react";
import { useRouter } from "next/navigation";
import { hasLocalPin, isReturningDevice } from "@/lib/auth";

export default function Root() {
  const router = useRouter();

  useEffect(() => {
    if (hasLocalPin() || localStorage.getItem("user_id")) {
      router.replace("/login");
    } else {
      router.replace(isReturningDevice() ? "/signin" : "/onboarding/welcome");
    }
  }, [router]);

  return null;
}
