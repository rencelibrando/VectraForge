"use client";

import { Suspense, useEffect } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import { Loader2 } from "lucide-react";

function ResearchRedirectHandler() {
  const router = useRouter();
  const searchParams = useSearchParams();

  useEffect(() => {
    const params = new URLSearchParams();
    for (const key of ["session", "kb", "prompt", "doc", "mode"]) {
      const value = searchParams.get(key)?.trim();
      if (value) params.set(key, value);
    }
    const qs = params.toString();
    router.replace(qs ? `/playground?${qs}` : "/playground");
  }, [router, searchParams]);

  return (
    <div className="flex-1 flex flex-col items-center justify-center gap-2.5 bg-card rounded-2xl border border-border text-muted-foreground">
      <Loader2 className="w-6 h-6 animate-spin text-primary" />
      <p className="text-xs font-medium">Redirecting to RAG Playground...</p>
    </div>
  );
}

export default function ResearchRedirectPage() {
  return (
    <Suspense
      fallback={
        <div className="flex-1 flex items-center justify-center bg-card rounded-2xl border border-border">
          <Loader2 className="w-6 h-6 animate-spin text-primary" />
        </div>
      }
    >
      <ResearchRedirectHandler />
    </Suspense>
  );
}
