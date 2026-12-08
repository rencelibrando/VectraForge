"use client";

import { Suspense, useEffect } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import { Loader2 } from "lucide-react";

function HistoryRedirectHandler() {
  const router = useRouter();
  const searchParams = useSearchParams();

  useEffect(() => {
    const sessionParam = searchParams.get("session")?.trim();
    if (sessionParam) {
      router.replace(`/playground?session=${encodeURIComponent(sessionParam)}`);
      return;
    }
    router.replace("/playground?tab=history");
  }, [router, searchParams]);

  return (
    <div className="flex flex-1 flex-col items-center justify-center gap-2 bg-background text-muted-foreground">
      <Loader2
        className="size-5 animate-spin text-primary"
        aria-hidden="true"
      />
      <p className="text-xs font-medium">
        Redirecting to RAG Playground History…
      </p>
    </div>
  );
}

export default function HistoryRedirectPage() {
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
      <HistoryRedirectHandler />
    </Suspense>
  );
}
