import type { Metadata } from "next";
import {
  Activity,
  CheckCircle2,
  Code2,
  Cpu,
  Database,
  Layers,
  ShieldCheck,
  type LucideIcon,
} from "lucide-react";
import { HeroAuthActions } from "@/components/landing/landing-auth-actions";
import { LandingCodeShowcase } from "@/components/landing/landing-code-showcase";
import { LandingFooter } from "@/components/landing/landing-footer";
import { LandingHeader } from "@/components/landing/landing-header";
import {
  LandingSection,
  LandingSectionHeader,
} from "@/components/landing/landing-section";
import { LandingShowcase } from "@/components/landing/landing-showcase";
import {
  LANDING_CAPABILITIES,
  LANDING_LIFECYCLE_STAGES,
  LANDING_METRICS,
  LANDING_SECURITY_ITEMS,
  type LandingCapabilityIconKey,
} from "@/lib/landing-content";

export const metadata: Metadata = {
  title: "VectraForge | Managed RAG & Knowledge Base Platform",
  description:
    "Multi-tenant managed RAG platform with layout-aware document ingestion, 27 embedding models, universal LLM and BYOM routing, Eval Studio, and a 41-endpoint scoped /v1 API.",
  openGraph: {
    title: "VectraForge | Managed RAG & Knowledge Base Platform",
    description:
      "Production RAG pipelines without vector infrastructure overhead. Isolated workspaces, hybrid pgvector search, guardrails, evaluations, and scoped /v1 APIs.",
    type: "website",
  },
};

const CAPABILITY_ICONS: Record<LandingCapabilityIconKey, LucideIcon> = {
  embeddings: Database,
  llm: Cpu,
  guardrails: ShieldCheck,
  evaluations: Activity,
  operations: Layers,
  api: Code2,
};

const DEVELOPER_API_HIGHLIGHTS = [
  {
    label: "Scoped API Keys",
    detail: "SHA-256 hashed rag_sk_live keys with 9 scopes, KB allowlists, and zero-downtime secret rotation.",
  },
  {
    label: "Streaming SSE & JSON",
    detail: "Single-KB and federated multi-KB chat or retrieval-only endpoints with citations and latency telemetry.",
  },
  {
    label: "Metadata Filter DSL & ACLs",
    detail: "Parameterized $eq, $in, $gte, $and, and $or predicates paired with document-level acl_groups.",
  },
  {
    label: "Built-In Interactive Reference",
    detail: "41-endpoint documentation portal with live Try It runner, HMAC webhook verification, and Markdown export.",
  },
] as const;

export default function LandingPage() {
  return (
    <div className="flex min-h-screen flex-col bg-background text-foreground">
      <a
        href="#main-content"
        className="sr-only focus:not-sr-only focus:fixed focus:top-2.5 focus:left-2.5 focus:z-50 focus:rounded-md focus:bg-primary focus:px-3 focus:py-1.5 focus:text-xs focus:font-medium focus:text-primary-foreground"
      >
        Skip to main content
      </a>

      <LandingHeader />

      <main id="main-content" className="flex-1">
        <section
          aria-labelledby="landing-hero-heading"
          className="border-b border-border bg-background py-14 sm:py-20 lg:py-24"
        >
          <div className="mx-auto grid w-full max-w-6xl grid-cols-1 gap-10 px-4 sm:px-6 lg:grid-cols-12 lg:items-center lg:gap-12 lg:px-8">
            <div className="space-y-6 lg:col-span-6">
              <div className="inline-flex items-center gap-2 rounded-md border border-border bg-card px-2.5 py-1 text-xs font-medium text-muted-foreground">
                <span className="size-1.5 rounded-full bg-green" aria-hidden="true" />
                <span>Multi-Tenant Managed RAG Platform</span>
              </div>

              <div className="space-y-4">
                <h1
                  id="landing-hero-heading"
                  className="font-heading text-3xl font-semibold tracking-tight text-foreground text-balance sm:text-4xl lg:text-[2.75rem] lg:leading-[1.12]"
                >
                  Production RAG pipelines without vector infrastructure
                  overhead.
                </h1>
                <p className="max-w-xl text-sm leading-relaxed text-muted-foreground text-pretty sm:text-base">
                  Upload business documents across 11 formats, choose from 27
                  local or cloud embedding models, connect any LLM or custom
                  BYOM endpoint, and ship grounded answers through a scoped{" "}
                  <code translate="no" className="font-mono text-foreground">
                    /v1
                  </code>{" "}
                  API.
                </p>
              </div>

              <HeroAuthActions />

              <ul className="flex flex-wrap items-center gap-x-5 gap-y-2 border-t border-border pt-5 text-xs text-muted-foreground">
                <li className="inline-flex items-center gap-1.5">
                  <CheckCircle2
                    className="size-3.5 shrink-0 text-green"
                    aria-hidden="true"
                  />
                  <span>PostgreSQL RLS Isolation</span>
                </li>
                <li className="inline-flex items-center gap-1.5">
                  <CheckCircle2
                    className="size-3.5 shrink-0 text-green"
                    aria-hidden="true"
                  />
                  <span>Zero-Downtime Re-Index</span>
                </li>
                <li className="inline-flex items-center gap-1.5">
                  <CheckCircle2
                    className="size-3.5 shrink-0 text-green"
                    aria-hidden="true"
                  />
                  <span>Self-Hosted or Cloud GPU Offload</span>
                </li>
              </ul>
            </div>

            <div className="min-w-0 lg:col-span-6">
              <LandingShowcase />
            </div>
          </div>

          <div className="mx-auto mt-12 w-full max-w-6xl px-4 sm:mt-16 sm:px-6 lg:px-8">
            <div
              aria-label="Verified platform specifications"
              className="grid grid-cols-1 gap-px overflow-hidden rounded-lg border border-border bg-border sm:grid-cols-2 lg:grid-cols-4"
            >
              {LANDING_METRICS.map((metric) => (
                <div
                  key={metric.label}
                  className="flex flex-col gap-1.5 bg-card p-5"
                >
                  <p className="font-mono text-2xl font-semibold tracking-tight text-foreground tabular-nums">
                    {metric.value}
                  </p>
                  <p className="text-xs font-semibold text-foreground">
                    {metric.label}
                  </p>
                  <p className="text-xs leading-relaxed text-muted-foreground">
                    {metric.detail}
                  </p>
                </div>
              ))}
            </div>
          </div>
        </section>

        <LandingSection
          id="pipeline"
          ariaLabelledBy="landing-pipeline-heading"
          tone="sunken"
        >
          <LandingSectionHeader
            eyebrow="End-to-End Lifecycle"
            title="From raw documents to verified, cited answers."
            titleId="landing-pipeline-heading"
            description="VectraForge manages every stage of the RAG lifecycle behind hexagonal ports and strict typed contracts, keeping ingestion decoupled from live retrieval."
          />

          <div className="mt-8 grid grid-cols-1 gap-px overflow-hidden rounded-lg border border-border bg-border sm:grid-cols-2 lg:grid-cols-4">
            {LANDING_LIFECYCLE_STAGES.map((stage) => (
              <article
                key={stage.step}
                className="flex flex-col justify-between gap-5 bg-card p-5"
              >
                <div className="space-y-2.5">
                  <span className="inline-block font-mono text-xs font-semibold text-primary tabular-nums">
                    {stage.step}
                  </span>
                  <h3 className="text-sm font-semibold tracking-tight text-foreground">
                    {stage.title}
                  </h3>
                  <p className="text-xs leading-relaxed text-muted-foreground">
                    {stage.summary}
                  </p>
                </div>

                <ul className="space-y-1.5 border-t border-border pt-3.5 text-[11px] text-muted-foreground">
                  {stage.highlights.map((item) => (
                    <li key={item} className="flex items-start gap-2">
                      <span
                        className="mt-1.5 size-1 shrink-0 rounded-full bg-primary"
                        aria-hidden="true"
                      />
                      <span>{item}</span>
                    </li>
                  ))}
                </ul>
              </article>
            ))}
          </div>
        </LandingSection>

        <LandingSection
          id="capabilities"
          ariaLabelledBy="landing-capabilities-heading"
          tone="default"
        >
          <LandingSectionHeader
            eyebrow="Platform Capabilities"
            title="Everything production RAG teams build once, managed in one workspace."
            titleId="landing-capabilities-heading"
            description="Built for multi-tenant engineering teams that need deterministic retrieval, observable latency, and full control over models and data residency."
          />

          <div className="mt-8 grid grid-cols-1 gap-px overflow-hidden rounded-lg border border-border bg-border md:grid-cols-2 lg:grid-cols-3">
            {LANDING_CAPABILITIES.map((capability) => {
              const Icon = CAPABILITY_ICONS[capability.iconKey];
              return (
                <article
                  key={capability.id}
                  className="flex flex-col justify-between gap-4 bg-card p-5 sm:p-6"
                >
                  <div className="space-y-2.5">
                    <div className="inline-flex size-8 items-center justify-center rounded-md bg-muted text-primary">
                      <Icon className="size-4" aria-hidden="true" />
                    </div>
                    <h3 className="text-sm font-semibold tracking-tight text-foreground">
                      {capability.title}
                    </h3>
                    <p className="text-xs leading-relaxed text-muted-foreground">
                      {capability.description}
                    </p>
                  </div>

                  <div className="flex flex-wrap gap-1.5 pt-1">
                    {capability.tags.map((tag) => (
                      <span
                        key={tag}
                        translate="no"
                        className="rounded-md bg-muted px-2 py-0.5 font-mono text-[11px] text-muted-foreground"
                      >
                        {tag}
                      </span>
                    ))}
                  </div>
                </article>
              );
            })}
          </div>
        </LandingSection>

        <LandingSection
          id="developer-api"
          ariaLabelledBy="landing-api-heading"
          tone="sunken"
        >
          <div className="grid grid-cols-1 gap-8 lg:grid-cols-12 lg:items-start lg:gap-10">
            <div className="space-y-6 lg:col-span-5">
              <LandingSectionHeader
                eyebrow="Developer API"
                title="Integrate grounded retrieval in minutes."
                titleId="landing-api-heading"
                description="Call single-KB or federated multi-KB endpoints over standard HTTP and Server-Sent Events using workspace-scoped API keys."
              />

              <dl className="divide-y divide-border border-y border-border">
                {DEVELOPER_API_HIGHLIGHTS.map((item) => (
                  <div key={item.label} className="space-y-1 py-3">
                    <dt className="text-xs font-semibold text-foreground">
                      {item.label}
                    </dt>
                    <dd className="text-xs leading-relaxed text-muted-foreground">
                      {item.detail}
                    </dd>
                  </div>
                ))}
              </dl>
            </div>

            <div className="min-w-0 lg:col-span-7">
              <LandingCodeShowcase />
            </div>
          </div>
        </LandingSection>

        <LandingSection
          id="security"
          ariaLabelledBy="landing-security-heading"
          tone="default"
        >
          <LandingSectionHeader
            eyebrow="Security & Deployment"
            title="Tenant isolation and credential hygiene enforced at every layer."
            titleId="landing-security-heading"
            description="Designed for self-hosted and multi-tenant B2B environments where storage privacy, secret encryption, and auditability are mandatory."
          />

          <div className="mt-8 divide-y divide-border border-y border-border">
            {LANDING_SECURITY_ITEMS.map((item) => (
              <div
                key={item.id}
                className="grid grid-cols-1 gap-3 py-6 lg:grid-cols-12 lg:gap-8"
              >
                <div className="space-y-1 lg:col-span-4">
                  <p className="font-mono text-[11px] uppercase tracking-wider text-muted-foreground">
                    {item.category}
                  </p>
                  <h3 className="text-sm font-semibold tracking-tight text-foreground">
                    {item.title}
                  </h3>
                </div>

                <div className="space-y-3 lg:col-span-8">
                  <p className="text-xs leading-relaxed text-muted-foreground sm:text-[13px]">
                    {item.description}
                  </p>
                  <ul className="flex flex-wrap gap-2">
                    {item.specs.map((spec) => (
                      <li
                        key={spec}
                        className="rounded-md bg-muted px-2.5 py-1 font-mono text-[11px] text-foreground"
                      >
                        {spec}
                      </li>
                    ))}
                  </ul>
                </div>
              </div>
            ))}
          </div>
        </LandingSection>
      </main>

      <LandingFooter />
    </div>
  );
}
