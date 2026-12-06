"use client";

import { useMemo, useState } from "react";
import {
  AlertTriangle,
  CheckCircle2,
  Cloud,
  CloudDownload,
  Cpu,
  Globe,
  HardDrive,
  Search,
  Server,
  ShieldAlert,
} from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Input } from "@/components/ui/input";
import { cn } from "@/lib/utils";
import type {
  EmbeddingDeploymentType,
  EmbeddingModel,
  SupportedEmbeddingDim,
} from "@/types/rag-contracts";

interface EmbeddingModelPickerProps {
  models: EmbeddingModel[];
  loading?: boolean;
  selectedModelId: string;
  selectedConnectionId?: string | null;
  selectedDim: number;
  onSelect: (selection: {
    model: EmbeddingModel;
    dim: SupportedEmbeddingDim;
    connectionId: string | null;
  }) => void;
}

const DEPLOYMENT_TABS: Array<{ value: "all" | EmbeddingDeploymentType; label: string }> = [
  { value: "all", label: "All Models" },
  { value: "local", label: "Local (Private)" },
  { value: "cloud_api", label: "Cloud API" },
  { value: "custom_api", label: "Custom BYOM" },
];

function modelKey(model: EmbeddingModel): string {
  return model.connection_id ? `${model.id}::${model.connection_id}` : model.id;
}

export function EmbeddingModelPicker({
  models,
  loading = false,
  selectedModelId,
  selectedConnectionId = null,
  selectedDim,
  onSelect,
}: EmbeddingModelPickerProps) {
  const [filterDeployment, setFilterDeployment] = useState<
    "all" | EmbeddingDeploymentType
  >("all");
  const [query, setQuery] = useState("");

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    return models.filter((m) => {
      if (filterDeployment !== "all" && m.deployment_type !== filterDeployment) {
        return false;
      }
      if (!q) return true;
      return (
        m.display_name.toLowerCase().includes(q) ||
        m.id.toLowerCase().includes(q) ||
        m.provider.toLowerCase().includes(q) ||
        m.languages.toLowerCase().includes(q) ||
        (m.recommended_for || "").toLowerCase().includes(q)
      );
    });
  }, [models, filterDeployment, query]);

  const activeModel = useMemo(
    () =>
      models.find(
        (m) =>
          m.id === selectedModelId &&
          (selectedConnectionId ? m.connection_id === selectedConnectionId : !m.metadata?.is_workspace_connection)
      ) || models.find((m) => m.id === selectedModelId),
    [models, selectedModelId, selectedConnectionId]
  );

  return (
    <div className="space-y-3">
      {/* Filter Controls */}
      <div className="flex flex-col sm:flex-row gap-2">
        <div className="relative flex-1">
          <Search className="w-3.5 h-3.5 text-muted-foreground absolute left-3 top-1/2 -translate-y-1/2" />
          <Input
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            aria-label="Filter embedding models"
            placeholder="Search by model, provider, or language…"
            className="pl-8 h-9 rounded-xl text-xs"
          />
        </div>
        <div className="inline-flex items-center rounded-xl border border-border bg-muted/40 p-0.5 gap-0.5 overflow-x-auto">
          {DEPLOYMENT_TABS.map((tab) => (
            <button
              key={tab.value}
              type="button"
              onClick={() => setFilterDeployment(tab.value)}
              className={cn(
                "px-2.5 py-1 rounded-lg text-[11px] font-medium whitespace-nowrap transition-colors cursor-pointer",
                filterDeployment === tab.value
                  ? "bg-card text-foreground shadow-xs border border-border/70"
                  : "text-muted-foreground hover:text-foreground"
              )}
            >
              {tab.label}
            </button>
          ))}
        </div>
      </div>

      {/* Model List */}
      <div className="max-h-60 overflow-y-auto space-y-2 pr-1">
        {loading ? (
          <div className="py-8 text-center text-xs text-muted-foreground">
            Loading embedding models catalog…
          </div>
        ) : filtered.length === 0 ? (
          <div className="py-8 text-center text-xs text-muted-foreground border border-dashed border-border rounded-xl">
            No embedding models match &ldquo;{query}&rdquo;.
          </div>
        ) : (
          filtered.map((model) => {
            const isSelected =
              model.id === selectedModelId &&
              ((selectedConnectionId && model.connection_id === selectedConnectionId) ||
                (!selectedConnectionId && !model.metadata?.is_workspace_connection));

            const DeploymentIcon =
              model.deployment_type === "local"
                ? Cpu
                : model.deployment_type === "cloud_api"
                ? Cloud
                : Server;

            return (
              <button
                key={modelKey(model)}
                type="button"
                onClick={() =>
                  onSelect({
                    model,
                    dim: model.dimensions,
                    connectionId: model.connection_id || null,
                  })
                }
                className={cn(
                  "w-full text-left p-3 rounded-xl border transition-colors cursor-pointer",
                  isSelected
                    ? "border-primary bg-primary/5 ring-1 ring-primary/30"
                    : "border-border/80 bg-card hover:border-primary/40 hover:bg-muted/30"
                )}
              >
                <div className="flex flex-wrap items-start justify-between gap-2">
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-1.5 flex-wrap">
                      <DeploymentIcon className="w-3.5 h-3.5 text-primary shrink-0" />
                      <span className="text-xs sm:text-sm font-semibold text-foreground">
                        {model.display_name}
                      </span>
                      <Badge variant="outline" className="text-[10px] h-4 px-1.5 font-mono">
                        {model.dimensions}d
                      </Badge>
                      <Badge variant="secondary" className="text-[10px] h-4 px-1.5">
                        {model.max_tokens.toLocaleString()} max tok
                      </Badge>
                    </div>
                    <p className="text-[11px] text-muted-foreground mt-0.5 line-clamp-1">
                      {model.recommended_for || model.id}
                    </p>
                  </div>

                  <div className="flex items-center gap-1.5 shrink-0">
                    {model.deployment_type === "local" &&
                      typeof model.is_downloaded === "boolean" &&
                      (model.is_downloaded ? (
                        <Badge
                          variant="outline"
                          className="text-[10px] h-5 px-1.5 bg-green-soft text-green border-green/30"
                        >
                          <HardDrive className="w-3 h-3 mr-1" aria-hidden="true" />
                          Downloaded
                        </Badge>
                      ) : (
                        <Badge
                          variant="outline"
                          className="text-[10px] h-5 px-1.5 bg-muted text-muted-foreground border-border"
                        >
                          <CloudDownload className="w-3 h-3 mr-1" aria-hidden="true" />
                          Not Downloaded
                        </Badge>
                      ))}
                    {model.is_ready ? (
                      <Badge
                        variant="outline"
                        className="text-[10px] h-5 px-1.5 bg-green-soft text-green border-green/30"
                      >
                        <CheckCircle2 className="w-3 h-3 mr-1" aria-hidden="true" />
                        Ready
                      </Badge>
                    ) : model.requires_remote_code ? (
                      <Badge
                        variant="outline"
                        className="text-[10px] h-5 px-1.5 bg-gold-soft text-gold border-gold/40"
                      >
                        <ShieldAlert className="w-3 h-3 mr-1" aria-hidden="true" />
                        Remote Code
                      </Badge>
                    ) : (
                      <Badge
                        variant="outline"
                        className="text-[10px] h-5 px-1.5 bg-gold-soft text-gold border-gold/40"
                      >
                        <AlertTriangle className="w-3 h-3 mr-1" aria-hidden="true" />
                        Key Required
                      </Badge>
                    )}
                  </div>
                </div>

                <div className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1 text-[10px] text-muted-foreground">
                  <span className="inline-flex items-center gap-1">
                    <Globe className="w-3 h-3" />
                    {model.languages}
                  </span>
                  <span className="font-mono">{model.provider}</span>
                  <span>
                    {model.estimated_cost_per_1m_tokens > 0
                      ? `$${model.estimated_cost_per_1m_tokens.toFixed(2)} / 1M tok`
                      : "Free (Local)"}
                  </span>
                  {model.supports_matryoshka && (
                    <span className="text-primary font-medium">Matryoshka</span>
                  )}
                  {model.connected_key_hint && (
                    <span className="font-mono text-green">
                      Key: {model.connected_key_hint}
                    </span>
                  )}
                </div>

                {!model.is_ready && model.readiness_reason && isSelected && (
                  <p className="mt-2 text-[11px] text-gold bg-gold-soft border border-gold/30 rounded-lg px-2.5 py-1.5">
                    {model.readiness_reason}
                  </p>
                )}
              </button>
            );
          })
        )}
      </div>

      {/* Matryoshka Dimension Selector */}
      {activeModel &&
        activeModel.supports_matryoshka &&
        activeModel.matryoshka_dims.length > 0 && (
          <div className="rounded-xl border border-border bg-muted/30 p-3 flex flex-wrap items-center justify-between gap-2">
            <div>
              <p className="text-xs font-medium text-foreground">
                Matryoshka Vector Dimensions
              </p>
              <p className="text-[11px] text-muted-foreground">
                Lower dimensions reduce HNSW memory footprint while retaining strong retrieval accuracy.
              </p>
            </div>
            <div className="flex items-center gap-1.5 flex-wrap">
              {activeModel.matryoshka_dims.map((dim) => (
                <button
                  key={dim}
                  type="button"
                  onClick={() =>
                    onSelect({
                      model: activeModel,
                      dim: dim as SupportedEmbeddingDim,
                      connectionId: activeModel.connection_id || null,
                    })
                  }
                  className={cn(
                    "px-2.5 py-1 rounded-lg text-xs font-mono border transition-colors cursor-pointer",
                    selectedDim === dim
                      ? "bg-primary text-primary-foreground border-primary"
                      : "bg-card text-foreground border-border hover:border-primary/50"
                  )}
                >
                  {dim}d
                </button>
              ))}
            </div>
          </div>
        )}
    </div>
  );
}
