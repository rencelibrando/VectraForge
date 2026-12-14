"use client";

import React from "react";
import { GitBranch, Loader2 } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import type {
  ConfigInheritanceMode,
  ConfigInheritanceSection,
} from "@/types/rag-contracts";

interface KbInheritanceBarProps {
  section: ConfigInheritanceSection;
  sectionLabel: string;
  mode: ConfigInheritanceMode;
  hasWorkspaceDefault: boolean;
  canEdit: boolean;
  saving?: boolean;
  onToggleMode: (section: ConfigInheritanceSection, nextMode: ConfigInheritanceMode) => Promise<boolean>;
}

export function KbInheritanceBar({
  section,
  sectionLabel,
  mode,
  hasWorkspaceDefault,
  canEdit,
  saving = false,
  onToggleMode,
}: KbInheritanceBarProps) {
  const isInheriting = mode === "inherit";
  if (!hasWorkspaceDefault && !isInheriting) {
    return null;
  }

  return (
    <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-border bg-muted/25 px-3.5 py-2.5 text-xs">
      <div className="flex flex-wrap items-center gap-2">
        <GitBranch className="size-3.5 text-primary" aria-hidden="true" />
        <span className="font-medium text-foreground">{sectionLabel}:</span>
        {isInheriting ? (
          <Badge variant="info">Inherited from Workspace Defaults</Badge>
        ) : (
          <Badge variant="outline">Custom KB Override</Badge>
        )}
        <span className="text-muted-foreground">
          {isInheriting
            ? "Live queries and ingestion resolve this section from Workspace All-in-One Config."
            : "This Knowledge Base uses its own local settings for this section."}
        </span>
      </div>

      {canEdit && (
        <Button
          type="button"
          variant="outline"
          size="xs"
          disabled={saving}
          onClick={() => void onToggleMode(section, isInheriting ? "override" : "inherit")}
          className="cursor-pointer"
        >
          {saving && <Loader2 className="animate-spin" aria-hidden="true" />}
          {isInheriting ? "Customize for this KB" : "Use Workspace Default"}
        </Button>
      )}
    </div>
  );
}
