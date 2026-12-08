"use client";

import React, { useEffect } from "react";
import { usePathname, useRouter } from "next/navigation";
import { Loader2, ShieldCheck } from "lucide-react";
import { useAuth } from "@/context/auth-context";
import { VectraForgeLogo } from "@/components/icons";

interface AuthGuardProps {
  children: React.ReactNode;
}

export function AuthGuard({ children }: AuthGuardProps) {
  const { isAuthenticated, isLoading } = useAuth();
  const router = useRouter();
  const pathname = usePathname();

  useEffect(() => {
    if (!isLoading && !isAuthenticated) {
      const redirectUrl = pathname
        ? `?redirect=${encodeURIComponent(pathname)}`
        : "";
      router.replace(`/login${redirectUrl}`);
    }
  }, [isLoading, isAuthenticated, router, pathname]);

  if (isLoading) {
    return (
      <div className="flex min-h-screen w-full flex-col items-center justify-center bg-background text-foreground">
        <div className="flex max-w-sm flex-col items-center gap-3 px-6 text-center">
          <div className="relative flex size-12 items-center justify-center rounded-lg border border-border bg-card">
            <VectraForgeLogo size={24} className="text-primary" />
            <span className="absolute -right-1 -bottom-1 flex size-4.5 items-center justify-center rounded-full border border-border bg-background">
              <ShieldCheck
                className="size-3 text-green"
                aria-hidden="true"
              />
            </span>
          </div>

          <div className="space-y-1">
            <h2 className="text-sm font-semibold tracking-tight text-foreground">
              VectraForge Security Gate
            </h2>
            <p className="text-xs text-muted-foreground">
              Verifying workspace session credentials…
            </p>
          </div>

          <div className="flex items-center gap-1.5 pt-1 text-xs font-medium text-muted-foreground">
            <Loader2
              className="size-3.5 animate-spin text-primary"
              aria-hidden="true"
            />
            <span>Securing workspace…</span>
          </div>
        </div>
      </div>
    );
  }

  if (!isAuthenticated) {
    return null;
  }

  return <>{children}</>;
}
