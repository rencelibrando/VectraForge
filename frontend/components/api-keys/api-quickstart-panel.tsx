"use client";

import { useMemo, useState } from "react";
import { Check, Code2, Copy, Terminal } from "lucide-react";
import { DataTableShell } from "@/components/layout/page-shell";
import { formatApiKeySnippetPlaceholder } from "@/lib/api-key-scopes";
import {
  QUICKSTART_ENDPOINTS,
  buildQuickstartSnippet,
  type QuickstartEndpoint,
  type QuickstartLanguage,
} from "@/lib/api-quickstart-snippets";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { SegmentedControlField } from "@/components/ui/segmented-control";
import { SelectField } from "@/components/ui/select";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import type { KnowledgeBase } from "@/types/rag-contracts";

interface ApiQuickstartPanelProps {
  externalApiBase: string;
  knowledgeBases: KnowledgeBase[];
  selectedKeyPrefix?: string | null;
}

export function ApiQuickstartPanel({
  externalApiBase,
  knowledgeBases,
  selectedKeyPrefix,
}: ApiQuickstartPanelProps) {
  const [selectedKbId, setSelectedKbId] = useState<string>("");
  const [endpoint, setEndpoint] = useState<QuickstartEndpoint>("chat_sse");
  const [language, setLanguage] = useState<QuickstartLanguage>("curl");
  const [copied, setCopied] = useState(false);

  const effectiveKbId = useMemo(() => {
    if (selectedKbId && knowledgeBases.some((kb) => kb.id === selectedKbId)) {
      return selectedKbId;
    }
    return knowledgeBases[0]?.id || "<YOUR_KB_ID>";
  }, [selectedKbId, knowledgeBases]);

  const activeEndpointMeta = useMemo(
    () => QUICKSTART_ENDPOINTS.find((item) => item.id === endpoint) || QUICKSTART_ENDPOINTS[0],
    [endpoint]
  );

  const apiKeyPlaceholder = formatApiKeySnippetPlaceholder(selectedKeyPrefix);

  const snippet = useMemo(
    () =>
      buildQuickstartSnippet(language, endpoint, {
        baseUrl: externalApiBase,
        kbId: effectiveKbId,
        apiKeyPlaceholder,
      }),
    [language, endpoint, externalApiBase, effectiveKbId, apiKeyPlaceholder]
  );

  const handleCopy = async () => {
    try {
      await navigator.clipboard.writeText(snippet);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch {
      // Ignore clipboard write errors in restricted contexts
    }
  };

  const endpointOptions = QUICKSTART_ENDPOINTS.map((item) => ({
    value: item.id,
    label: (
      <span className="inline-flex items-center gap-1.5">
        <span className="font-mono text-[10px] uppercase opacity-75">{item.method}</span>
        <span>{item.label}</span>
      </span>
    ),
  }));

  return (
    <DataTableShell
      header={
        <>
          <div className="flex items-center gap-2">
            <Terminal className="size-3.5 text-primary" aria-hidden="true" />
            <div>
              <h2 className="text-xs font-semibold text-foreground">
                Developer Quickstart ({externalApiBase}/v1)
              </h2>
              <p className="text-[11px] text-muted-foreground">
                Pre-filled examples for calling the external Managed RAG, Knowledge Base, Metrics,
                and Operations endpoints.
              </p>
            </div>
          </div>

          <div className="flex shrink-0 items-center gap-2">
            <Label htmlFor="quickstart-kb-select" className="shrink-0 text-xs text-muted-foreground">
              Target KB
            </Label>
            <div className="w-52">
              <SelectField
                id="quickstart-kb-select"
                size="sm"
                value={effectiveKbId}
                onValueChange={setSelectedKbId}
                options={
                  knowledgeBases.length === 0
                    ? [{ value: "<YOUR_KB_ID>", label: "No KB created yet" }]
                    : knowledgeBases.map((kb) => ({
                        value: kb.id,
                        label: `${kb.name} (${kb.embedding_dim}d)`,
                      }))
                }
              />
            </div>
          </div>
        </>
      }
    >
      <div className="divide-y divide-border">
        <div className="flex flex-wrap items-center justify-between gap-2.5 px-4 py-3">
          <div className="max-w-full overflow-x-auto">
            <SegmentedControlField
              ariaLabel="Quickstart API endpoint"
              size="sm"
              value={endpoint}
              onValueChange={setEndpoint}
              options={endpointOptions}
            />
          </div>
          <Badge variant="outline" className="font-mono text-[10px]">
            scope: {activeEndpointMeta.scope}
          </Badge>
        </div>

        <div className="flex flex-wrap items-center justify-between gap-2 bg-muted/20 px-4 py-2 text-xs">
          <div className="flex min-w-0 items-center gap-2">
            <Code2 className="size-3.5 shrink-0 text-primary" aria-hidden="true" />
            <code className="truncate font-mono text-foreground">
              {activeEndpointMeta.method} {activeEndpointMeta.pathTemplate}
            </code>
          </div>
          <span className="hidden text-[11px] text-muted-foreground md:inline">
            {activeEndpointMeta.description}
          </span>
        </div>

        <Tabs
          value={language}
          onValueChange={(val) => setLanguage(val as QuickstartLanguage)}
          className="gap-0"
        >
          <div className="flex items-center justify-between gap-2 border-b border-border px-4">
            <TabsList className="w-auto border-b-0">
              <TabsTrigger value="curl">cURL</TabsTrigger>
              <TabsTrigger value="typescript">TypeScript</TabsTrigger>
              <TabsTrigger value="python">Python</TabsTrigger>
            </TabsList>

            <Button
              type="button"
              variant="ghost"
              size="xs"
              onClick={() => void handleCopy()}
              className="cursor-pointer"
            >
              {copied ? (
                <>
                  <Check className="text-green" aria-hidden="true" />
                  Copied
                </>
              ) : (
                <>
                  <Copy aria-hidden="true" />
                  Copy Snippet
                </>
              )}
            </Button>
          </div>

          {(["curl", "typescript", "python"] as QuickstartLanguage[]).map((lang) => (
            <TabsContent key={lang} value={lang}>
              <pre className="overflow-x-auto bg-muted/35 p-4 font-mono text-xs leading-relaxed text-foreground">
                <code>{snippet}</code>
              </pre>
            </TabsContent>
          ))}
        </Tabs>
      </div>
    </DataTableShell>
  );
}
