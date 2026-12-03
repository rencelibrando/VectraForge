import { CheckCircle2, Cpu, Database, ShieldCheck } from "lucide-react";
import { VectraForgeLogo } from "@/components/icons";
import Link from "next/link";

export default function AuthLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  return (
    <div className="min-h-screen w-full flex flex-col lg:flex-row bg-background">
      {/* Left Branding Panel */}
      <div className="hidden lg:flex flex-col justify-between w-5/12 xl:w-1/2 bg-[#0A0D14] p-6 lg:p-8 xl:p-14 text-slate-100 border-r border-border/40 relative overflow-hidden">
        {/* Subtle geometric grid background */}
        <div
          className="absolute inset-0 opacity-[0.03] pointer-events-none"
          style={{
            backgroundImage: `radial-gradient(circle at 1px 1px, #ffffff 1px, transparent 0)`,
            backgroundSize: "28px 28px",
          }}
        />

        {/* Top Branding */}
        <div className="relative z-10">
          <Link href="/" className="inline-flex items-center gap-2.5 group focus:outline-none">
            <VectraForgeLogo size={24} className="text-primary shrink-0" />
            <div>
              <div className="flex items-center gap-2">
                <span className="font-bold text-xl tracking-tight text-white group-hover:text-primary transition-colors">
                  VectraForge
                </span>
              </div>
              <p className="text-xs text-slate-400">Managed RAG &amp; Knowledge Base Platform</p>
            </div>
          </Link>
        </div>

        {/* Middle Core Capabilities */}
        <div className="relative z-10 max-w-xl my-auto py-6 xl:py-10 space-y-5 xl:space-y-8">
          <div>
            <h1 className="text-3xl xl:text-4xl font-semibold text-white tracking-tight leading-tight">
              Production RAG pipelines without vector infrastructure overhead.
            </h1>
            <p className="text-slate-400 text-base mt-4 leading-relaxed">
              Upload business documents, choose any local or cloud embedding model, connect your preferred LLM or custom API, and deploy grounded retrieval through one managed workspace.
            </p>
          </div>

          <div className="space-y-4 pt-2 border-t border-slate-800/80">
            <div className="flex items-start gap-3">
              <Database strokeWidth={1.75} className="w-4.5 h-4.5 text-emerald-400 shrink-0 mt-0.5" aria-hidden="true" />
              <div>
                <h2 className="text-sm font-medium text-slate-200">Multi-Model Embedding Catalog</h2>
                <p className="text-xs text-slate-400">
                  Local HuggingFace, OpenAI, Gemini, Cohere, Voyage, and custom endpoints with zero-downtime re-indexing.
                </p>
              </div>
            </div>

            <div className="flex items-start gap-3">
              <Cpu strokeWidth={1.75} className="w-4.5 h-4.5 text-indigo-400 shrink-0 mt-0.5" aria-hidden="true" />
              <div>
                <h2 className="text-sm font-medium text-slate-200">Universal LLM &amp; Custom BYOM APIs</h2>
                <p className="text-xs text-slate-400">
                  Connect commercial cloud APIs, self-hosted inference servers, or proprietary HTTP endpoints with encrypted credentials.
                </p>
              </div>
            </div>

            <div className="flex items-start gap-3">
              <ShieldCheck strokeWidth={1.75} className="w-4.5 h-4.5 text-blue-400 shrink-0 mt-0.5" aria-hidden="true" />
              <div>
                <h2 className="text-sm font-medium text-slate-200">Tenant-Isolated Hybrid Search &amp; Guardrails</h2>
                <p className="text-xs text-slate-400">
                  Row-level workspace isolation, private storage, hybrid RRF search, customizable personas, and scoped developer API keys.
                </p>
              </div>
            </div>
          </div>
        </div>

        {/* Bottom Metadata */}
        <div className="relative z-10 pt-6 border-t border-slate-900 flex items-center justify-between text-xs text-slate-500">
          <span className="inline-flex items-center gap-1.5">
            <CheckCircle2 className="w-3.5 h-3.5 text-emerald-500" aria-hidden="true" />
            Multi-Tenant Workspace Isolation
          </span>
        </div>
      </div>

      {/* Right Form Panel */}
      <div className="w-full lg:w-7/12 xl:w-1/2 flex flex-col justify-between p-5 sm:p-8 lg:p-8 xl:p-12 overflow-y-auto custom-scrollbar">
        {/* Mobile Header */}
        <div className="lg:hidden flex items-center justify-between pb-6 border-b border-border mb-6">
          <Link href="/" className="flex items-center gap-2.5">
            <VectraForgeLogo size={22} className="text-primary shrink-0" />
            <span className="font-bold text-lg text-foreground">VectraForge</span>
          </Link>
        </div>

        {/* Content Container */}
        <div className="w-full my-auto flex justify-center py-4">
          {children}
        </div>
      </div>
    </div>
  );
}
