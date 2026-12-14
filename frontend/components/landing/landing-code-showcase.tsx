"use client";

import * as React from "react";
import { Check, Copy } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import {
  LANDING_CODE_SNIPPETS,
  type LandingCodeLanguage,
} from "@/lib/landing-content";

const SNIPPET_BY_ID = new Map(
  LANDING_CODE_SNIPPETS.map((snippet) => [snippet.id, snippet])
);

export function LandingCodeShowcase() {
  const [activeLanguage, setActiveLanguage] =
    React.useState<LandingCodeLanguage>("curl");
  const [copied, setCopied] = React.useState(false);
  const resetTimerRef = React.useRef<ReturnType<typeof setTimeout> | null>(null);

  React.useEffect(() => {
    return () => {
      if (resetTimerRef.current) {
        clearTimeout(resetTimerRef.current);
      }
    };
  }, []);

  const handleCopy = async () => {
    const activeSnippet = SNIPPET_BY_ID.get(activeLanguage);
    if (!activeSnippet || !navigator.clipboard) return;
    try {
      await navigator.clipboard.writeText(activeSnippet.code);
      setCopied(true);
      if (resetTimerRef.current) {
        clearTimeout(resetTimerRef.current);
      }
      resetTimerRef.current = setTimeout(() => {
        setCopied(false);
      }, 2000);
    } catch {
      setCopied(false);
    }
  };

  return (
    <div className="overflow-hidden rounded-lg border border-border bg-card">
      <Tabs
        value={activeLanguage}
        onValueChange={(next) => {
          setActiveLanguage(next as LandingCodeLanguage);
          setCopied(false);
        }}
        className="gap-0"
      >
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border bg-muted/40 px-3 pt-1">
          <TabsList
            aria-label="Developer API code example languages"
            className="w-auto border-b-0"
          >
            {LANDING_CODE_SNIPPETS.map((snippet) => (
              <TabsTrigger
                key={snippet.id}
                value={snippet.id}
                className="h-9 px-3 text-xs"
              >
                {snippet.label}
              </TabsTrigger>
            ))}
          </TabsList>

          <div className="flex items-center gap-2 pb-1">
            <span
              translate="no"
              className="hidden font-mono text-[11px] text-muted-foreground sm:inline"
            >
              POST /v1/kbs/:kbId/chat
            </span>
            <Button
              type="button"
              variant="ghost"
              size="xs"
              onClick={handleCopy}
              aria-label="Copy code snippet"
              className="touch-manipulation"
            >
              {copied ? (
                <>
                  <Check className="size-3 text-green" aria-hidden="true" />
                  <span>Copied</span>
                </>
              ) : (
                <>
                  <Copy className="size-3" aria-hidden="true" />
                  <span>Copy</span>
                </>
              )}
            </Button>
          </div>
        </div>

        <span className="sr-only" aria-live="polite">
          {copied ? "Code snippet copied to clipboard." : ""}
        </span>

        {LANDING_CODE_SNIPPETS.map((snippet) => (
          <TabsContent key={snippet.id} value={snippet.id} className="p-0">
            <pre
              translate="no"
              className="custom-scrollbar overflow-x-auto bg-muted/20 p-4 font-mono text-xs leading-relaxed text-foreground dark:bg-surface-sunken"
            >
              <code>{snippet.code}</code>
            </pre>
          </TabsContent>
        ))}
      </Tabs>
    </div>
  );
}
