"use client";

import { useMemo, useState } from "react";
import { useRouter } from "next/navigation";
import {
  AlertTriangle,
  ArrowRight,
  CheckCircle2,
  Cloud,
  Cpu,
  Globe,
  Search,
  Server,
  ShieldAlert,
} from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { SelectField } from "@/components/ui/select";
import { Skeleton } from "@/components/ui/skeleton";
import type {
  EmbeddingDeploymentType,
  EmbeddingModel,
  EmbeddingModelsRuntimeInfo,
} from "@/types/rag-contracts";

interface EmbeddingCatalogTabProps {
  models: EmbeddingModel[];
  runtime: EmbeddingModelsRuntimeInfo | null;
  loading: boolean;
  canEdit: boolean;
}

const DIM_OPTIONS = ["all", "384", "512", "768", "1024", "1536", "3072"] as const;

export function EmbeddingCatalogTab({
  models,
  runtime,
  loading,
  canEdit,
}: EmbeddingCatalogTabProps) {
  const router = useRouter();
  const [search, setSearch] = useState("");
  const [deploymentFilter, setDeploymentFilter] = useState<"all" | EmbeddingDeploymentType>(
    "all"
  );
  const [dimFilter, setDimFilter] = useState<string>("all");
  const [readinessFilter, setReadinessFilter] = useState<"all" | "ready" | "setup">("all");

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    return models.filter((model) => {
      if (deploymentFilter !== "all" && model.deployment_type !== deploymentFilter) {
        return false;
      }
      if (dimFilter !== "all") {
        const target = Number(dimFilter);
        const matchesNative = model.dimensions === target;
        const matchesMatryoshka = model.matryoshka_dims.includes(target);
        if (!matchesNative && !matchesMatryoshka) return false;
      }
      if (readinessFilter === "ready" && !model.is_ready) return false;
      if (readinessFilter === "setup" && model.is_ready) return false;
      if (!q) return true;
      return (
        model.display_name.toLowerCase().includes(q) ||
        model.id.toLowerCase().includes(q) ||
        model.provider.toLowerCase().includes(q) ||
        model.languages.toLowerCase().includes(q) ||
        (model.recommended_for || "").toLowerCase().includes(q)
      );
    });
  }, [models, search, deploymentFilter, dimFilter, readinessFilter]);

  const handleCreateKbWithModel = (model: EmbeddingModel) => {
    const params = new URLSearchParams({ create: "1", model: model.id });
    if (model.connection_id) {
      params.set("connection_id", model.connection_id);
    }
    router.push(`/knowledge-bases?${params.toString()}`);
  };

  return (
    <div className="space-y-4">
      {runtime && (
        <div className="flex flex-wrap items-center gap-2 rounded-xl border border-border bg-muted/30 px-3.5 py-2.5 text-xs">
          <span className="font-medium text-foreground">Embedding Engine Runtime:</span>
          <Badge variant="outline" className="font-mono text-[11px]">
            device={runtime.embedding_device}
          </Badge>
          <Badge variant="outline" className="font-mono text-[11px]">
            remote_code={runtime.allow_remote_code ? "enabled" : "disabled"}
          </Badge>
          <Badge variant="outline" className="font-mono text-[11px]">
            hf_offline={runtime.hf_hub_offline ? "1" : "0"}
          </Badge>
        </div>
      )}

      <div className="flex flex-col lg:flex-row gap-2.5">
        <div className="relative flex-1">
          <Search className="w-4 h-4 text-muted-foreground absolute left-3 top-1/2 -translate-y-1/2" aria-hidden="true" />
          <Input
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            aria-label="Search embedding models"
            placeholder="Search by model name, provider, language, or use case…"
            className="pl-9 h-9"
          />
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <div className="w-40">
            <SelectField
              ariaLabel="Filter by deployment type"
              size="sm"
              value={deploymentFilter}
              onValueChange={(v) =>
                setDeploymentFilter(v as "all" | EmbeddingDeploymentType)
              }
              options={[
                { value: "all", label: "All Deployments" },
                { value: "local", label: "Local (Private)" },
                { value: "cloud_api", label: "Cloud API" },
                { value: "custom_api", label: "Custom BYOM" },
              ]}
            />
          </div>

          <div className="w-36">
            <SelectField
              ariaLabel="Filter by dimensions"
              size="sm"
              value={dimFilter}
              onValueChange={setDimFilter}
              options={DIM_OPTIONS.map((dim) => ({
                value: dim,
                label: dim === "all" ? "All Dimensions" : `${dim}d`,
              }))}
            />
          </div>

          <div className="w-36">
            <SelectField
              ariaLabel="Filter by readiness"
              size="sm"
              value={readinessFilter}
              onValueChange={(v) =>
                setReadinessFilter(v as "all" | "ready" | "setup")
              }
              options={[
                { value: "all", label: "All Statuses" },
                { value: "ready", label: "Ready Only" },
                { value: "setup", label: "Needs Setup" },
              ]}
            />
          </div>
        </div>
      </div>

      <Card className="overflow-hidden">
        <CardContent className="p-0">
          {loading ? (
            <div className="p-4 space-y-3">
              {Array.from({ length: 6 }).map((_, idx) => (
                <Skeleton key={idx} className="h-12 w-full rounded-lg" />
              ))}
            </div>
          ) : filtered.length === 0 ? (
            <div className="py-12 text-center text-sm text-muted-foreground">
              No embedding models match the current filters.
            </div>
          ) : (
            <>
              <div className="divide-y divide-border/70 md:hidden">
                {filtered.map((model) => {
                  const rowKey = model.connection_id
                    ? `${model.id}::${model.connection_id}`
                    : model.id;
                  return (
                    <div key={`m-${rowKey}`} className="p-3.5 space-y-2 text-xs">
                      <div className="flex items-start justify-between gap-2">
                        <div className="min-w-0">
                          <p className="font-semibold text-foreground truncate">
                            {model.display_name}
                          </p>
                          <p className="text-[11px] font-mono text-muted-foreground truncate">
                            {model.model_name}
                          </p>
                        </div>
                        {model.is_ready ? (
                          <Badge
                            variant="outline"
                            className="bg-green-soft text-green border-green/30 text-[10px] shrink-0"
                          >
                            Ready
                          </Badge>
                        ) : (
                          <Badge
                            variant="outline"
                            className="bg-gold-soft text-gold border-gold/40 text-[10px] shrink-0"
                          >
                            {model.requires_remote_code ? "Remote Code" : "Setup Needed"}
                          </Badge>
                        )}
                      </div>
                      <div className="flex flex-wrap items-center gap-2 text-[11px] text-muted-foreground font-mono">
                        <span>{model.provider}</span>
                        <span>&middot;</span>
                        <span>{model.dimensions}d</span>
                        <span>&middot;</span>
                        <span>{model.max_tokens.toLocaleString()} tok</span>
                        <span>&middot;</span>
                        <span>
                          {model.estimated_cost_per_1m_tokens > 0
                            ? `$${model.estimated_cost_per_1m_tokens.toFixed(2)}/1M`
                            : "Free"}
                        </span>
                      </div>
                      <div className="flex items-center justify-between gap-2 pt-1">
                        <span className="text-[11px] text-muted-foreground truncate">
                          {model.languages}
                        </span>
                        <Button
                          size="sm"
                          variant="outline"
                          className="h-7 text-xs shrink-0"
                          disabled={!canEdit}
                          onClick={() => handleCreateKbWithModel(model)}
                        >
                          Create KB
                          <ArrowRight className="w-3 h-3 ml-1" aria-hidden="true" />
                        </Button>
                      </div>
                    </div>
                  );
                })}
              </div>

              <div className="hidden md:block overflow-x-auto">
              <table className="w-full text-left border-collapse text-xs">
                <thead>
                  <tr className="border-b border-border bg-muted/40 text-muted-foreground">
                    <th className="py-2.5 px-3.5 font-medium">Model</th>
                    <th className="py-2.5 px-3 font-medium">Provider</th>
                    <th className="py-2.5 px-3 font-medium">Dimensions</th>
                    <th className="py-2.5 px-3 font-medium">Max Tokens</th>
                    <th className="py-2.5 px-3 font-medium">Languages</th>
                    <th className="py-2.5 px-3 font-medium">Est. Cost / 1M</th>
                    <th className="py-2.5 px-3 font-medium">Readiness</th>
                    <th className="py-2.5 px-3.5 font-medium text-right">Action</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-border/70">
                  {filtered.map((model) => {
                    const rowKey = model.connection_id
                      ? `${model.id}::${model.connection_id}`
                      : model.id;
                    const DeploymentIcon =
                      model.deployment_type === "local"
                        ? Cpu
                        : model.deployment_type === "cloud_api"
                        ? Cloud
                        : Server;

                    return (
                      <tr key={rowKey} className="hover:bg-muted/25 transition-colors">
                        <td className="py-3 px-3.5 max-w-xs">
                          <div className="flex items-center gap-1.5">
                            <DeploymentIcon className="w-3.5 h-3.5 text-primary shrink-0" />
                            <span className="font-semibold text-foreground">
                              {model.display_name}
                            </span>
                          </div>
                          <p className="text-[11px] font-mono text-muted-foreground truncate mt-0.5">
                            {model.model_name}
                          </p>
                          {model.recommended_for && (
                            <p className="text-[11px] text-muted-foreground line-clamp-1 mt-0.5">
                              {model.recommended_for}
                            </p>
                          )}
                        </td>

                        <td className="py-3 px-3 whitespace-nowrap">
                          <Badge variant="outline" className="font-mono text-[10px]">
                            {model.provider}
                          </Badge>
                        </td>

                        <td className="py-3 px-3 whitespace-nowrap">
                          <div className="font-mono font-semibold text-foreground">
                            {model.dimensions}d
                          </div>
                          {model.supports_matryoshka && model.matryoshka_dims.length > 0 && (
                            <p className="text-[10px] text-primary font-mono mt-0.5">
                              Matryoshka: {model.matryoshka_dims.join(", ")}
                            </p>
                          )}
                        </td>

                        <td className="py-3 px-3 font-mono whitespace-nowrap">
                          {model.max_tokens.toLocaleString()}
                        </td>

                        <td className="py-3 px-3 whitespace-nowrap">
                          <span className="inline-flex items-center gap-1 text-muted-foreground">
                            <Globe className="w-3 h-3 shrink-0" />
                            {model.languages}
                          </span>
                        </td>

                        <td className="py-3 px-3 font-mono whitespace-nowrap">
                          {model.estimated_cost_per_1m_tokens > 0
                            ? `$${model.estimated_cost_per_1m_tokens.toFixed(2)}`
                            : "Free"}
                        </td>

                        <td className="py-3 px-3">
                          {model.is_ready ? (
                            <div className="space-y-0.5">
                              <Badge
                                variant="outline"
                                className="bg-green-soft text-green border-green/30 text-[10px]"
                              >
                                <CheckCircle2 className="w-3 h-3 mr-1" aria-hidden="true" />
                                Ready
                              </Badge>
                              {model.connected_key_hint && (
                                <p className="text-[10px] font-mono text-muted-foreground">
                                  {model.connected_key_hint}
                                </p>
                              )}
                            </div>
                          ) : model.requires_remote_code ? (
                            <div className="space-y-0.5">
                              <Badge
                                variant="outline"
                                className="bg-gold-soft text-gold border-gold/40 text-[10px]"
                              >
                                <ShieldAlert className="w-3 h-3 mr-1" aria-hidden="true" />
                                Remote Code
                              </Badge>
                              {model.readiness_reason && (
                                <p className="text-[10px] text-muted-foreground max-w-[180px] line-clamp-2">
                                  {model.readiness_reason}
                                </p>
                              )}
                            </div>
                          ) : (
                            <div className="space-y-0.5">
                              <Badge
                                variant="outline"
                                className="bg-gold-soft text-gold border-gold/40 text-[10px]"
                              >
                                <AlertTriangle className="w-3 h-3 mr-1" aria-hidden="true" />
                                Setup Needed
                              </Badge>
                              {model.readiness_reason && (
                                <p className="text-[10px] text-muted-foreground max-w-[180px] line-clamp-2">
                                  {model.readiness_reason}
                                </p>
                              )}
                            </div>
                          )}
                        </td>

                        <td className="py-3 px-3.5 text-right whitespace-nowrap">
                          <Button
                            size="sm"
                            variant="outline"
                            className="h-7 text-xs"
                            disabled={!canEdit}
                            onClick={() => handleCreateKbWithModel(model)}
                          >
                            Create KB
                            <ArrowRight className="w-3 h-3 ml-1" aria-hidden="true" />
                          </Button>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
            </>
          )}
        </CardContent>
      </Card>
    </div>
  );
}
