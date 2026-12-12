"use client";

import { useEffect, useState } from "react";
import { usePathname, useRouter } from "next/navigation";
import { hasCompletedSetupHere, isReturningDevice } from "@/lib/auth";

export default function OnboardingLayout({ children }: { children: React.ReactNode }) {
  const router = useRouter();
  const pathname = usePathname();
  const [allowedPath, setAllowedPath] = useState<string>();

  useEffect(() => {
    if (hasCompletedSetupHere()) {
      router.replace("/login");
    } else if (pathname === "/onboarding/welcome" && isReturningDevice() && !localStorage.getItem("user_id")) {
      router.replace("/signin");
    } else {
      setAllowedPath(pathname);
    }
  }, [pathname, router]);

  return allowedPath === pathname ? <>{children}</> : null;
}
