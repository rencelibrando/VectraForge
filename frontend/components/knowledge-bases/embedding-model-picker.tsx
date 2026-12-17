"use client";

import { useMemo, useState } from "react";
import { Listbox, ListboxItem } from "@ui-sdk/react/listbox";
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
import { SegmentedControlField } from "@/components/ui/segmented-control";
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
  { value: "all", label: "All" },
  { value: "local", label: "Local" },
  { value: "cloud_api", label: "Cloud API" },
  { value: "custom_api", label: "BYOM" },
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
  const [filterDeployment, setFilterDeployment] = useState<"all" | EmbeddingDeploymentType>("all");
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
          (selectedConnectionId
            ? m.connection_id === selectedConnectionId
            : !m.metadata?.is_workspace_connection)
      ) || models.find((m) => m.id === selectedModelId),
    [models, selectedModelId, selectedConnectionId]
  );

  const selectedKey = activeModel ? modelKey(activeModel) : null;

  const handleSelectKey = (nextKey: string | null) => {
    if (!nextKey) return;
    const match = filtered.find((m) => modelKey(m) === nextKey) ?? models.find((m) => modelKey(m) === nextKey);
    if (!match) return;
    onSelect({
      model: match,
      dim: match.dimensions,
      connectionId: match.connection_id || null,
    });
  };

  return (
    <div className="space-y-2.5">
      <div className="flex flex-col gap-2 sm:flex-row sm:items-center">
        <div className="relative flex-1">
          <Search
            className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-muted-foreground"
            aria-hidden="true"
          />
          <Input
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            aria-label="Filter embedding models"
            placeholder="Search by model, provider, or language…"
            className="pl-8"
          />
        </div>
        <SegmentedControlField
          ariaLabel="Filter embedding deployment type"
          size="sm"
          value={filterDeployment}
          onValueChange={setFilterDeployment}
          options={DEPLOYMENT_TABS}
        />
      </div>

      <div className="custom-scrollbar max-h-64 overflow-y-auto rounded-lg border border-border bg-card">
        {loading ? (
          <div className="py-8 text-center text-xs text-muted-foreground">
            Loading embedding models catalog…
          </div>
        ) : filtered.length === 0 ? (
          <div className="py-8 text-center text-xs text-muted-foreground">
            No embedding models match &ldquo;{query}&rdquo;.
          </div>
        ) : (
          <Listbox
            aria-label="Embedding models"
            value={selectedKey}
            onValueChange={(next) => handleSelectKey(next)}
            className="w-full max-w-none divide-y divide-border rounded-none border-0 bg-transparent p-0 outline-none"
          >
            {filtered.map((model) => {
              const key = modelKey(model);
              const isSelected = key === selectedKey;

              const DeploymentIcon =
                model.deployment_type === "local"
                  ? Cpu
                  : model.deployment_type === "cloud_api"
                    ? Cloud
                    : Server;

              return (
                <ListboxItem
                  key={key}
                  value={key}
                  className="relative block w-full cursor-pointer rounded-none px-3.5 py-3 text-left transition-colors outline-none hover:bg-muted/35 data-highlighted:bg-muted/45 data-selected:bg-muted/60 data-selected:before:absolute data-selected:before:inset-y-0 data-selected:before:left-0 data-selected:before:w-0.5 data-selected:before:bg-primary focus-visible:ring-2 focus-visible:ring-ring/40 focus-visible:ring-inset"
                >
                  <div className="flex flex-col gap-2 sm:flex-row sm:items-start sm:justify-between">
                    <div className="min-w-0 flex-1">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <DeploymentIcon
                          className="size-3.5 shrink-0 text-primary"
                          aria-hidden="true"
                        />
                        <span className="text-xs font-semibold text-foreground sm:text-[13px]">
                          {model.display_name}
                        </span>
                        <Badge variant="outline" className="font-mono text-[10px] tabular-nums">
                          {model.dimensions}d
                        </Badge>
                        <Badge variant="secondary" className="text-[10px] tabular-nums">
                          {model.max_tokens.toLocaleString()} max tok
                        </Badge>
                      </div>
                      <p className="mt-0.5 line-clamp-1 text-[11px] text-muted-foreground">
                        {model.recommended_for || model.id}
                      </p>
                    </div>

                    <div className="flex shrink-0 items-center gap-1.5">
                      {model.deployment_type === "local" &&
                        typeof model.is_downloaded === "boolean" &&
                        (model.is_downloaded ? (
                          <Badge variant="success" className="text-[10px]">
                            <HardDrive aria-hidden="true" />
                            Downloaded
                          </Badge>
                        ) : (
                          <Badge variant="secondary" className="text-[10px]">
                            <CloudDownload aria-hidden="true" />
                            Not Downloaded
                          </Badge>
                        ))}
                      {model.is_ready ? (
                        <Badge variant="success" className="text-[10px]">
                          <CheckCircle2 aria-hidden="true" />
                          Ready
                        </Badge>
                      ) : model.requires_remote_code ? (
                        <Badge variant="warning" className="text-[10px]">
                          <ShieldAlert aria-hidden="true" />
                          Remote Code
                        </Badge>
                      ) : (
                        <Badge variant="warning" className="text-[10px]">
                          <AlertTriangle aria-hidden="true" />
                          Key Required
                        </Badge>
                      )}
                    </div>
                  </div>

                  <div className="mt-1.5 flex flex-wrap items-center gap-x-3 gap-y-0.5 text-[10px] text-muted-foreground tabular-nums">
                    <span className="inline-flex items-center gap-1">
                      <Globe className="size-3" aria-hidden="true" />
                      {model.languages}
                    </span>
                    <span className="font-mono">{model.provider}</span>
                    <span>
                      {model.estimated_cost_per_1m_tokens > 0
                        ? `$${model.estimated_cost_per_1m_tokens.toFixed(2)} / 1M tok`
                        : "Free (Local)"}
                    </span>
                    {model.supports_matryoshka && (
                      <span className="font-medium text-primary">Matryoshka</span>
                    )}
                    {model.connected_key_hint && (
                      <span className="font-mono text-green">
                        Key: {model.connected_key_hint}
                      </span>
                    )}
                  </div>

                  {!model.is_ready && model.readiness_reason && isSelected && (
                    <p className="mt-2 rounded-md border border-gold/30 bg-gold-soft px-2.5 py-1.5 text-[11px] text-gold">
                      {model.readiness_reason}
                    </p>
                  )}
                </ListboxItem>
              );
            })}
          </Listbox>
        )}
      </div>

      {activeModel &&
        activeModel.supports_matryoshka &&
        activeModel.matryoshka_dims.length > 0 && (
          <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-border bg-muted/25 px-3.5 py-2.5">
            <div>
              <p className="text-xs font-medium text-foreground">
                Matryoshka Vector Dimensions
              </p>
              <p className="text-[11px] text-muted-foreground">
                Lower dimensions reduce HNSW memory footprint while retaining retrieval accuracy.
              </p>
            </div>
            <SegmentedControlField
              ariaLabel="Matryoshka vector dimensions"
              size="sm"
              value={String(selectedDim)}
              onValueChange={(next) =>
                onSelect({
                  model: activeModel,
                  dim: Number(next) as SupportedEmbeddingDim,
                  connectionId: activeModel.connection_id || null,
                })
              }
              options={activeModel.matryoshka_dims.map((dim) => ({
                value: String(dim),
                label: <span className="font-mono tabular-nums">{dim}d</span>,
              }))}
            />
          </div>
        )}
    </div>
  );
}
