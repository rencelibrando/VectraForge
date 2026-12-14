import Link from "next/link";
import { VectraForgeLogo } from "@/components/icons";
import { FooterAuthActions } from "@/components/landing/landing-auth-actions";
import { LANDING_NAV_ITEMS } from "@/lib/landing-content";

export function LandingFooter() {
  return (
    <>
      <section
        aria-labelledby="landing-cta-heading"
        className="border-b border-border bg-muted/35 py-16 dark:bg-surface-sunken sm:py-20"
      >
        <div className="mx-auto flex w-full max-w-3xl flex-col items-center gap-5 px-4 text-center sm:px-6">
          <p className="font-mono text-[11px] font-medium uppercase tracking-wider text-muted-foreground">
            Get Started
          </p>
          <h2
            id="landing-cta-heading"
            className="font-heading text-2xl font-semibold tracking-tight text-foreground text-balance sm:text-3xl"
          >
            Deploy grounded RAG pipelines for your workspace.
          </h2>
          <p className="max-w-xl text-sm leading-relaxed text-muted-foreground text-pretty">
            Create an isolated workspace in seconds, upload your first knowledge
            base, and query through the Playground or scoped{" "}
            <code translate="no" className="font-mono text-foreground">
              /v1
            </code>{" "}
            API.
          </p>
          <div className="pt-1">
            <FooterAuthActions />
          </div>
        </div>
      </section>

      <footer className="bg-background py-8">
        <div className="mx-auto flex w-full max-w-6xl flex-col gap-6 px-4 sm:flex-row sm:items-center sm:justify-between sm:px-6 lg:px-8">
          <div className="flex flex-col gap-1.5">
            <Link
              href="/"
              className="inline-flex w-fit items-center gap-2 rounded-md outline-none touch-manipulation focus-visible:ring-2 focus-visible:ring-ring/40"
            >
              <VectraForgeLogo size={18} className="shrink-0 text-primary" />
              <span
                translate="no"
                className="text-sm font-semibold tracking-tight text-foreground"
              >
                VectraForge
              </span>
            </Link>
            <p className="text-xs text-muted-foreground">
              Managed RAG &amp; Knowledge Base Platform · Next.js, Express,
              FastAPI &amp; PostgreSQL pgvector
            </p>
          </div>

          <nav
            aria-label="Footer"
            className="flex flex-wrap items-center gap-x-5 gap-y-2 text-xs text-muted-foreground"
          >
            {LANDING_NAV_ITEMS.map((item) => (
              <a
                key={item.href}
                href={item.href}
                className="rounded-sm transition-colors duration-150 hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/40 focus-visible:outline-none"
              >
                {item.label}
              </a>
            ))}
            <Link
              href="/login"
              className="rounded-sm font-medium text-foreground transition-colors duration-150 hover:text-primary focus-visible:ring-2 focus-visible:ring-ring/40 focus-visible:outline-none"
            >
              Sign In
            </Link>
            <Link
              href="/signup"
              className="rounded-sm font-medium text-foreground transition-colors duration-150 hover:text-primary focus-visible:ring-2 focus-visible:ring-ring/40 focus-visible:outline-none"
            >
              Sign Up
            </Link>
          </nav>
        </div>
      </footer>
    </>
  );
}
