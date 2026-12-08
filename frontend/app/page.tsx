"use client";

import { useEffect } from "react";
import { useRouter } from "next/navigation";
import { Loader2 } from "lucide-react";
import { useAuth } from "@/context/auth-context";
import { VectraForgeLogo } from "@/components/icons";

export default function RootHomePage() {
  const { isAuthenticated, isLoading } = useAuth();
  const router = useRouter();

  useEffect(() => {
    if (!isLoading) {
      if (isAuthenticated) {
        router.replace("/dashboard");
      } else {
        router.replace("/login");
      }
    }
  }, [isAuthenticated, isLoading, router]);

  return (
    <div className="flex min-h-screen w-full flex-col items-center justify-center bg-background text-foreground">
      <div className="flex max-w-sm flex-col items-center gap-3 px-6 text-center">
        <VectraForgeLogo size={32} className="text-primary" />
        <div className="space-y-1">
          <h1 className="text-sm font-semibold tracking-tight text-foreground">
            VectraForge
          </h1>
          <p className="text-xs text-muted-foreground">
            Verifying workspace session credentials…
          </p>
        </div>
        <div className="flex items-center gap-1.5 pt-1 text-xs font-medium text-muted-foreground">
          <Loader2 className="size-3.5 animate-spin text-primary" aria-hidden="true" />
          <span>Starting workspace…</span>
        </div>
      </div>
    </div>
  );
}
