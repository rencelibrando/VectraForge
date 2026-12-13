"use client";

import React, { useState } from "react";
import { Check, Copy, Server, ShieldCheck } from "lucide-react";
import { InspectorDrawer, StatusBanner } from "@/components/layout/page-shell";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import {
  WORKER_DOCKER_SNIPPET,
  WORKER_MODAL_SNIPPET,
  WORKER_RUNPOD_SNIPPET,
} from "@/lib/embedding-compute";

interface EmbeddingWorkerQuickstartDrawerProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
}

function CopyableCodeBlock({
  title,
  code,
  caption,
}: {
  title: string;
  code: string;
  caption: string;
}) {
  const [copied, setCopied] = useState(false);

  const handleCopy = async () => {
    try {
      await navigator.clipboard.writeText(code);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1800);
    } catch {
      setCopied(false);
    }
  };

  return (
    <div className="space-y-2 rounded-lg border border-border bg-card p-3.5">
      <div className="flex items-center justify-between gap-2">
        <span className="text-xs font-semibold text-foreground">{title}</span>
        <Button
          type="button"
          size="xs"
          variant="outline"
          onClick={() => void handleCopy()}
        >
          {copied ? (
            <>
              <Check className="size-3" aria-hidden="true" />
              Copied
            </>
          ) : (
            <>
              <Copy className="size-3" aria-hidden="true" />
              Copy
            </>
          )}
        </Button>
      </div>
      <pre className="overflow-x-auto rounded-md border border-border bg-muted/40 p-3 font-mono text-[11px] leading-relaxed text-foreground">
        <code>{code}</code>
      </pre>
      <p className="text-[11px] text-muted-foreground">{caption}</p>
    </div>
  );
}

export function EmbeddingWorkerQuickstartDrawer({
  open,
  onOpenChange,
}: EmbeddingWorkerQuickstartDrawerProps) {
  return (
    <InspectorDrawer
      open={open}
      onOpenChange={onOpenChange}
      title="Deploy Self-Hosted GPU Worker"
      description="Run VectraForge's lightweight embedding microservice on any cloud GPU VM or serverless GPU platform while keeping documents and PostgreSQL on-premises."
      headerBadge={
        <Badge variant="outline" className="font-mono text-[10px]">
          <Server className="size-3" aria-hidden="true" />
          deploy/embedding-worker/
        </Badge>
      }
    >
      <div className="space-y-4">
        <StatusBanner variant="info">
          <div className="flex items-start gap-2 text-xs">
            <ShieldCheck className="mt-0.5 size-3.5 shrink-0" aria-hidden="true" />
            <span>
              Put HTTPS in front of port 8080 (Caddy, Nginx, or Cloudflare Tunnel) and set{" "}
              <code className="font-mono">X-Embedding-Compute-Key</code> to match{" "}
              <code className="font-mono">EMBEDDING_WORKER_API_KEY</code>.
            </span>
          </div>
        </StatusBanner>

        <Tabs defaultValue="docker">
          <TabsList aria-label="GPU worker deployment targets">
            <TabsTrigger value="docker">Docker GPU VM</TabsTrigger>
            <TabsTrigger value="runpod">RunPod Serverless</TabsTrigger>
            <TabsTrigger value="modal">Modal GPU</TabsTrigger>
          </TabsList>

          <TabsContent value="docker" className="mt-3 space-y-3">
            <CopyableCodeBlock
              title="1-Command GPU Container (EC2 / GCE / Lambda / Vast.ai)"
              code={WORKER_DOCKER_SNIPPET}
              caption="Runs PyTorch CUDA bf16/fp16 autocast with non-root workeruser and model allowlist enforcement."
            />
          </TabsContent>

          <TabsContent value="runpod" className="mt-3 space-y-3">
            <CopyableCodeBlock
              title="RunPod Scale-to-Zero Serverless Worker"
              code={WORKER_RUNPOD_SNIPPET}
              caption="Register the resulting endpoint in VectraForge using the RunPod Serverless provider."
            />
          </TabsContent>

          <TabsContent value="modal" className="mt-3 space-y-3">
            <CopyableCodeBlock
              title="Modal @modal.fastapi_endpoint GPU Worker"
              code={WORKER_MODAL_SNIPPET}
              caption="Auto-scales to zero with persistent Hugging Face weight caching in a Modal Volume."
            />
          </TabsContent>
        </Tabs>

        <div className="space-y-1.5 rounded-lg border border-border bg-muted/20 p-3.5 text-xs">
          <p className="font-semibold text-foreground">Supported Endpoints Exposed by Worker</p>
          <ul className="space-y-1 font-mono text-[11px] text-muted-foreground">
            <li>GET /health (device, GPU name, loaded_models)</li>
            <li>GET /v1/models (allowlisted models, auth required)</li>
            <li>POST /v1/embeddings (OpenAI-compatible batch + Matryoshka dims)</li>
          </ul>
        </div>
      </div>
    </InspectorDrawer>
  );
}
