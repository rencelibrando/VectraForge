import Link from "next/link";
import { VectraForgeLogo } from "@/components/icons";
import { ThemeToggle } from "@/components/theme-toggle";
import { HeaderAuthActions } from "@/components/landing/landing-auth-actions";
import { LANDING_NAV_ITEMS } from "@/lib/landing-content";

export function LandingHeader() {
  return (
    <header className="sticky top-0 z-40 border-b border-border bg-background/90 backdrop-blur-sm">
      <div className="mx-auto flex h-14 w-full max-w-6xl items-center justify-between gap-4 px-4 sm:px-6 lg:px-8">
        <Link
          href="/"
          className="inline-flex shrink-0 items-center gap-2.5 rounded-md py-1 outline-none touch-manipulation focus-visible:ring-2 focus-visible:ring-ring/40"
        >
          <VectraForgeLogo size={22} className="shrink-0 text-primary" />
          <span
            translate="no"
            className="text-sm font-semibold tracking-tight text-foreground sm:text-[15px]"
          >
            VectraForge
          </span>
        </Link>

        <nav
          aria-label="Primary"
          className="hidden items-center gap-6 md:flex"
        >
          {LANDING_NAV_ITEMS.map((item) => (
            <a
              key={item.href}
              href={item.href}
              className="rounded-sm text-[13px] font-medium text-muted-foreground transition-colors duration-150 hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/40 focus-visible:outline-none"
            >
              {item.label}
            </a>
          ))}
        </nav>

        <div className="flex shrink-0 items-center gap-1.5 sm:gap-2">
          <ThemeToggle />
          <HeaderAuthActions />
        </div>
      </div>
    </header>
  );
}
