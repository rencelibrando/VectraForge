"use client";

import * as React from "react";
import Link from "next/link";
import { ArrowRight } from "lucide-react";
import { useAuth } from "@/context/auth-context";
import { buttonVariants } from "@/components/ui/button";
import { cn } from "@/lib/utils";

const emptySubscribe = () => () => {};

function useShowDashboardCta(): boolean {
  const { isAuthenticated, isLoading } = useAuth();
  const mounted = React.useSyncExternalStore(
    emptySubscribe,
    () => true,
    () => false
  );
  return mounted && !isLoading && isAuthenticated;
}

export function HeaderAuthActions() {
  const showDashboard = useShowDashboardCta();

  if (showDashboard) {
    return (
      <Link
        href="/dashboard"
        className={cn(
          buttonVariants({ variant: "default", size: "sm" }),
          "touch-manipulation"
        )}
      >
        <span>Open Dashboard</span>
        <ArrowRight className="size-3.5" aria-hidden="true" />
      </Link>
    );
  }

  return (
    <div className="flex items-center gap-2">
      <Link
        href="/login"
        className={cn(
          buttonVariants({ variant: "ghost", size: "sm" }),
          "touch-manipulation text-foreground"
        )}
      >
        Sign In
      </Link>
      <Link
        href="/signup"
        className={cn(
          buttonVariants({ variant: "default", size: "sm" }),
          "touch-manipulation"
        )}
      >
        Sign Up
      </Link>
    </div>
  );
}

export function HeroAuthActions() {
  const showDashboard = useShowDashboardCta();

  if (showDashboard) {
    return (
      <div className="flex flex-wrap items-center gap-3">
        <Link
          href="/dashboard"
          className={cn(
            buttonVariants({ variant: "default", size: "lg" }),
            "h-10 touch-manipulation px-5"
          )}
        >
          <span>Open Dashboard</span>
          <ArrowRight className="size-4" aria-hidden="true" />
        </Link>
      </div>
    );
  }

  return (
    <div className="flex flex-wrap items-center gap-3">
      <Link
        href="/signup"
        className={cn(
          buttonVariants({ variant: "default", size: "lg" }),
          "h-10 touch-manipulation px-5"
        )}
      >
        <span>Sign Up</span>
        <ArrowRight className="size-4" aria-hidden="true" />
      </Link>
      <Link
        href="/login"
        className={cn(
          buttonVariants({ variant: "outline", size: "lg" }),
          "h-10 touch-manipulation px-5"
        )}
      >
        Sign In
      </Link>
    </div>
  );
}

export function FooterAuthActions() {
  const showDashboard = useShowDashboardCta();

  if (showDashboard) {
    return (
      <Link
        href="/dashboard"
        className={cn(
          buttonVariants({ variant: "default", size: "lg" }),
          "h-10 touch-manipulation px-5"
        )}
      >
        <span>Open Dashboard</span>
        <ArrowRight className="size-4" aria-hidden="true" />
      </Link>
    );
  }

  return (
    <div className="flex flex-wrap items-center justify-center gap-3">
      <Link
        href="/signup"
        className={cn(
          buttonVariants({ variant: "default", size: "lg" }),
          "h-10 touch-manipulation px-5"
        )}
      >
        <span>Sign Up</span>
        <ArrowRight className="size-4" aria-hidden="true" />
      </Link>
      <Link
        href="/login"
        className={cn(
          buttonVariants({ variant: "outline", size: "lg" }),
          "h-10 touch-manipulation px-5"
        )}
      >
        Sign In
      </Link>
    </div>
  );
}
