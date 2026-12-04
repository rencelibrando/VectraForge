"use client";

import { useMemo, useState } from "react";
import { Check, Code2, Copy, Terminal } from "lucide-react";
import {
  QUICKSTART_ENDPOINTS,
  buildQuickstartSnippet,
  type QuickstartEndpoint,
  type QuickstartLanguage,
} from "@/lib/api-quickstart-snippets";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { Label } from "@/components/ui/label";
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

  const apiKeyPlaceholder = selectedKeyPrefix
    ? `${selectedKeyPrefix}_YOUR_SECRET`
    : "rag_sk_live_YOUR_API_KEY";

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

  return (
    <Card className="border-border/80">
      <CardHeader className="pb-3">
        <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
          <div>
            <CardTitle className="text-base flex items-center gap-2">
              <Terminal className="w-4 h-4 text-primary" />
              Developer Quickstart ({externalApiBase}/v1)
            </CardTitle>
            <CardDescription className="mt-1">
              Pre-filled examples for calling the external Managed RAG API from backend services,
              agents, or CI pipelines.
            </CardDescription>
          </div>

          <div className="flex items-center gap-2 shrink-0">
            <Label htmlFor="quickstart-kb-select" className="text-xs text-muted-foreground shrink-0">
              Target KB:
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
        </div>
      </CardHeader>

      <CardContent className="space-y-4">
        <div className="flex flex-wrap gap-1.5">
          {QUICKSTART_ENDPOINTS.map((item) => {
            const active = item.id === endpoint;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => setEndpoint(item.id)}
                className={`inline-flex items-center gap-1.5 rounded-lg border px-2.5 py-1.5 text-xs font-medium transition-colors cursor-pointer ${
                  active
                    ? "border-primary bg-primary/10 text-primary"
                    : "border-border bg-background text-muted-foreground hover:bg-muted/50 hover:text-foreground"
                }`}
              >
                <span className="font-mono text-[10px] uppercase opacity-80">{item.method}</span>
                <span>{item.label}</span>
              </button>
            );
          })}
        </div>

        <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-border/70 bg-muted/25 px-3 py-2 text-xs">
          <div className="flex items-center gap-2 min-w-0">
            <Code2 className="w-3.5 h-3.5 text-primary shrink-0" />
            <code className="font-mono text-foreground truncate">
              {activeEndpointMeta.method} {activeEndpointMeta.pathTemplate}
            </code>
          </div>
          <div className="flex items-center gap-2">
            <span className="text-muted-foreground hidden md:inline">
              {activeEndpointMeta.description}
            </span>
            <Badge variant="outline" className="font-mono text-[10px]">
              scope: {activeEndpointMeta.scope}
            </Badge>
          </div>
        </div>

        <Tabs
          value={language}
          onValueChange={(val) => setLanguage(val as QuickstartLanguage)}
          className="w-full"
        >
          <div className="flex items-center justify-between gap-2">
            <TabsList>
              <TabsTrigger value="curl">cURL</TabsTrigger>
              <TabsTrigger value="typescript">TypeScript</TabsTrigger>
              <TabsTrigger value="python">Python</TabsTrigger>
            </TabsList>

            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={() => void handleCopy()}
              className="gap-1.5 h-8 text-xs"
            >
              {copied ? (
                <>
                  <Check className="w-3.5 h-3.5 text-green" aria-hidden="true" />
                  Copied
                </>
              ) : (
                <>
                  <Copy className="w-3.5 h-3.5" aria-hidden="true" />
                  Copy Snippet
                </>
              )}
            </Button>
          </div>

          {(["curl", "typescript", "python"] as QuickstartLanguage[]).map((lang) => (
            <TabsContent key={lang} value={lang} className="mt-3">
              <pre className="rounded-xl border border-border bg-muted/60 text-foreground p-4 text-xs font-mono overflow-x-auto leading-relaxed">
                <code>{snippet}</code>
              </pre>
            </TabsContent>
          ))}
        </Tabs>
      </CardContent>
    </Card>
  );
}
