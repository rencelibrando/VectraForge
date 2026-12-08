import Link from "next/link";
import { CheckCircle2, Cpu, Database, ShieldCheck } from "lucide-react";
import { VectraForgeLogo } from "@/components/icons";
import { ThemeToggle } from "@/components/theme-toggle";

export default function AuthLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  return (
    <div className="flex min-h-screen w-full flex-col bg-background text-foreground lg:flex-row">
      <aside className="relative hidden w-5/12 flex-col justify-between overflow-hidden border-r border-border bg-muted/40 p-8 dark:bg-surface-sunken lg:flex xl:w-1/2 xl:p-14">
        <div className="relative z-10">
          <Link
            href="/"
            className="group inline-flex items-center gap-2.5 rounded-md outline-none focus-visible:ring-2 focus-visible:ring-ring/40"
          >
            <VectraForgeLogo size={24} className="shrink-0 text-primary" />
            <div>
              <span className="block text-base font-semibold tracking-tight text-foreground">
                VectraForge
              </span>
              <p className="text-xs text-muted-foreground">
                Managed RAG &amp; Knowledge Base Platform
              </p>
            </div>
          </Link>
        </div>

        <div className="relative z-10 my-auto max-w-lg space-y-6 py-8">
          <div className="space-y-3">
            <p className="font-heading text-2xl leading-tight font-semibold tracking-tight text-foreground xl:text-3xl">
              Production RAG pipelines without vector infrastructure overhead.
            </p>
            <p className="text-sm leading-relaxed text-muted-foreground">
              Upload business documents, choose any local or cloud embedding
              model, connect your preferred LLM or custom API, and deploy
              grounded retrieval through one managed workspace.
            </p>
          </div>

          <div className="divide-y divide-border border-y border-border">
            <div className="flex items-start gap-3 py-3.5">
              <Database
                strokeWidth={1.75}
                className="mt-0.5 size-4 shrink-0 text-green"
                aria-hidden="true"
              />
              <div className="space-y-0.5">
                <h2 className="text-[13px] font-semibold text-foreground">
                  Multi-Model Embedding Catalog
                </h2>
                <p className="text-xs leading-relaxed text-muted-foreground">
                  Local HuggingFace, OpenAI, Gemini, Cohere, Voyage, and custom
                  endpoints with zero-downtime re-indexing.
                </p>
              </div>
            </div>

            <div className="flex items-start gap-3 py-3.5">
              <Cpu
                strokeWidth={1.75}
                className="mt-0.5 size-4 shrink-0 text-primary"
                aria-hidden="true"
              />
              <div className="space-y-0.5">
                <h2 className="text-[13px] font-semibold text-foreground">
                  Universal LLM &amp; Custom BYOM APIs
                </h2>
                <p className="text-xs leading-relaxed text-muted-foreground">
                  Connect commercial cloud APIs, self-hosted inference servers,
                  or proprietary HTTP endpoints with encrypted credentials.
                </p>
              </div>
            </div>

            <div className="flex items-start gap-3 py-3.5">
              <ShieldCheck
                strokeWidth={1.75}
                className="mt-0.5 size-4 shrink-0 text-blue-text"
                aria-hidden="true"
              />
              <div className="space-y-0.5">
                <h2 className="text-[13px] font-semibold text-foreground">
                  Tenant-Isolated Hybrid Search &amp; Guardrails
                </h2>
                <p className="text-xs leading-relaxed text-muted-foreground">
                  Row-level workspace isolation, private storage, hybrid RRF
                  search, customizable personas, and scoped developer API keys.
                </p>
              </div>
            </div>
          </div>
        </div>

        <div className="relative z-10 flex items-center justify-between border-t border-border pt-4 text-xs text-muted-foreground">
          <span className="inline-flex items-center gap-1.5">
            <CheckCircle2 className="size-3.5 text-green" aria-hidden="true" />
            Multi-Tenant Workspace Isolation
          </span>
        </div>
      </aside>

      <div className="flex w-full flex-col justify-between overflow-y-auto p-5 sm:p-8 lg:w-7/12 xl:w-1/2 xl:p-12">
        <div className="flex items-center justify-between border-b border-border pb-4 lg:border-b-0 lg:pb-0">
          <Link
            href="/"
            className="flex items-center gap-2 rounded-md outline-none focus-visible:ring-2 focus-visible:ring-ring/40 lg:hidden"
          >
            <VectraForgeLogo size={20} className="shrink-0 text-primary" />
            <span className="text-sm font-semibold tracking-tight text-foreground">
              VectraForge
            </span>
          </Link>
          <div className="ml-auto">
            <ThemeToggle />
          </div>
        </div>

        <div className="my-auto flex w-full justify-center py-6">{children}</div>
      </div>
    </div>
  );
}
