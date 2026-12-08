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
    <div className="flex flex-1 flex-col items-center justify-center gap-2 bg-background text-muted-foreground">
      <Loader2
        className="size-5 animate-spin text-primary"
        aria-hidden="true"
      />
      <p className="text-xs font-medium">Redirecting to RAG Playground…</p>
    </div>
  );
}

export default function ResearchRedirectPage() {
  return (
    <Suspense
      fallback={
        <div className="flex flex-1 items-center justify-center bg-background">
          <Loader2
            className="size-5 animate-spin text-primary"
            aria-hidden="true"
          />
        </div>
      }
    >
      <ResearchRedirectHandler />
    </Suspense>
  );
}
