"use client";

import React, { useState } from "react";
import { Loader2, Shield } from "lucide-react";
import { StatusBanner } from "@/components/layout/page-shell";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogBody,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { SelectField } from "@/components/ui/select";
import { Switch } from "@/components/ui/switch";
import { Textarea } from "@/components/ui/textarea";
import type { BackupProviderCatalogItem, BackupProviderType } from "@/types/rag-contracts";

export const PROVIDER_LABELS: Record<BackupProviderType, string> = {
  cloudflare_r2: "Cloudflare R2",
  aws_s3: "Amazon S3",
  gcs: "Google Cloud Storage",
  backblaze_b2: "Backblaze B2",
  custom_s3: "Custom S3-Compatible",
};

export interface TargetFormState {
  id: string | null;
  name: string;
  provider: BackupProviderType;
  bucket: string;
  region: string;
  endpoint_url: string;
  path_prefix: string;
  force_path_style: boolean;
  retention_max_backups: number;
  include_storage_files: boolean;
  schedule_enabled: boolean;
  schedule_interval_hours: number;
  is_default: boolean;
  account_id: string;
  access_key_id: string;
  secret_access_key: string;
  service_account_json: string;
}

export const EMPTY_BACKUP_FORM: TargetFormState = {
  id: null,
  name: "",
  provider: "cloudflare_r2",
  bucket: "",
  region: "auto",
  endpoint_url: "",
  path_prefix: "vectraforge-backups",
  force_path_style: true,
  retention_max_backups: 14,
  include_storage_files: true,
  schedule_enabled: false,
  schedule_interval_hours: 24,
  is_default: true,
  account_id: "",
  access_key_id: "",
  secret_access_key: "",
  service_account_json: "",
};

const PROVIDER_OPTIONS = (Object.keys(PROVIDER_LABELS) as BackupProviderType[]).map((key) => ({
  value: key,
  label: PROVIDER_LABELS[key],
}));

interface BackupTargetModalProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  form: TargetFormState;
  setForm: React.Dispatch<React.SetStateAction<TargetFormState>>;
  providers: BackupProviderCatalogItem[];
  saving: boolean;
  error: string | null;
  onSave: () => Promise<void>;
}

/**
 * Modal dialog for creating or updating an encrypted cloud backup target.
 * Includes the provider selector and in-modal validation feedback.
 */
export function BackupTargetModal({
  open,
  onOpenChange,
  form,
  setForm,
  providers,
  saving,
  error,
  onSave,
}: BackupTargetModalProps) {
  const [localError, setLocalError] = useState<string | null>(null);
  const displayError = localError || error;

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!form.name.trim()) {
      setLocalError("Target display name is required.");
      return;
    }
    if (!form.bucket.trim()) {
      setLocalError("Bucket name is required.");
      return;
    }
    setLocalError(null);
    await onSave();
  };

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!next) setLocalError(null);
        onOpenChange(next);
      }}
    >
      <DialogContent className="sm:max-w-2xl p-0 flex flex-col overflow-hidden bg-card border-border rounded-2xl">
        <DialogHeader className="p-5 pb-4 border-b border-border/60">
          <DialogTitle className="text-base font-semibold">
            {form.id ? "Edit Cloud Backup Target" : "Add Encrypted Cloud Backup Target"}
          </DialogTitle>
          <DialogDescription className="text-xs mt-1">
            Credentials are encrypted with AES-256-GCM before saving. Leave credential fields blank
            when editing to keep existing encrypted keys.
          </DialogDescription>
        </DialogHeader>

        <form onSubmit={handleSubmit} className="flex min-h-0 flex-1 flex-col overflow-hidden">
          <DialogBody className="p-5 space-y-4">
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div className="space-y-1.5">
                <Label htmlFor="backup-name" className="text-xs font-medium">
                  Display Name
                </Label>
                <Input
                  id="backup-name"
                  value={form.name}
                  onChange={(e) => setForm({ ...form, name: e.target.value })}
                  placeholder="Production R2 Vault"
                  className="rounded-xl h-9 text-xs"
                />
              </div>

              <div className="space-y-1.5">
                <Label htmlFor="backup-provider" className="text-xs font-medium">
                  Cloud Provider
                </Label>
                <SelectField
                  id="backup-provider"
                  value={form.provider}
                  disabled={Boolean(form.id)}
                  onValueChange={(val) => {
                    const nextProv = val as BackupProviderType;
                    const meta = providers.find((p) => p.id === nextProv);
                    setForm({
                      ...form,
                      provider: nextProv,
                      region: meta?.default_region || "auto",
                      force_path_style: nextProv !== "aws_s3" && nextProv !== "gcs",
                    });
                  }}
                  options={PROVIDER_OPTIONS}
                  size="sm"
                />
              </div>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
              <div className="space-y-1.5">
                <Label htmlFor="backup-bucket" className="text-xs font-medium">
                  Bucket Name
                </Label>
                <Input
                  id="backup-bucket"
                  value={form.bucket}
                  onChange={(e) => setForm({ ...form, bucket: e.target.value })}
                  placeholder="vectraforge-prod-backups"
                  spellCheck={false}
                  className="rounded-xl h-9 text-xs font-mono"
                />
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="backup-region" className="text-xs font-medium">
                  Region
                </Label>
                <Input
                  id="backup-region"
                  value={form.region}
                  onChange={(e) => setForm({ ...form, region: e.target.value })}
                  placeholder="auto or us-east-1"
                  spellCheck={false}
                  className="rounded-xl h-9 text-xs font-mono"
                />
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="backup-prefix" className="text-xs font-medium">
                  Path Prefix
                </Label>
                <Input
                  id="backup-prefix"
                  value={form.path_prefix}
                  onChange={(e) => setForm({ ...form, path_prefix: e.target.value })}
                  placeholder="vectraforge-backups"
                  spellCheck={false}
                  className="rounded-xl h-9 text-xs font-mono"
                />
              </div>
            </div>

            {(form.provider === "cloudflare_r2" ||
              form.provider === "backblaze_b2" ||
              form.provider === "custom_s3") && (
              <div className="space-y-1.5">
                <Label htmlFor="backup-endpoint" className="text-xs font-medium">
                  S3 Endpoint URL
                </Label>
                <Input
                  id="backup-endpoint"
                  value={form.endpoint_url}
                  onChange={(e) => setForm({ ...form, endpoint_url: e.target.value })}
                  placeholder={
                    form.provider === "cloudflare_r2"
                      ? "https://<account_id>.r2.cloudflarestorage.com"
                      : "https://s3.us-west-004.backblazeb2.com"
                  }
                  spellCheck={false}
                  className="rounded-xl h-9 text-xs font-mono"
                />
              </div>
            )}

            <div className="rounded-xl border border-border/70 bg-muted/20 p-3.5 space-y-3">
              <div className="flex items-center gap-2 text-xs font-semibold text-foreground">
                <Shield className="w-3.5 h-3.5 text-primary" aria-hidden="true" />
                Credentials (Write-Only)
              </div>

              {form.provider === "gcs" ? (
                <div className="space-y-1.5">
                  <Label htmlFor="backup-gcs-json" className="text-xs font-medium">
                    Service Account JSON
                  </Label>
                  <Textarea
                    id="backup-gcs-json"
                    value={form.service_account_json}
                    onChange={(e) => setForm({ ...form, service_account_json: e.target.value })}
                    rows={4}
                    spellCheck={false}
                    placeholder='{"type": "service_account", "project_id": "..."}'
                    className="font-mono text-xs"
                  />
                </div>
              ) : (
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  {form.provider === "cloudflare_r2" && (
                    <div className="sm:col-span-2 space-y-1.5">
                      <Label htmlFor="backup-account-id" className="text-xs font-medium">
                        Cloudflare Account ID (optional if Endpoint URL is set)
                      </Label>
                      <Input
                        id="backup-account-id"
                        value={form.account_id}
                        onChange={(e) => setForm({ ...form, account_id: e.target.value })}
                        placeholder="32-hex Cloudflare Account ID"
                        spellCheck={false}
                        className="rounded-xl h-9 text-xs font-mono"
                      />
                    </div>
                  )}
                  <div className="space-y-1.5">
                    <Label htmlFor="backup-access-key" className="text-xs font-medium">
                      Access Key ID
                    </Label>
                    <Input
                      id="backup-access-key"
                      value={form.access_key_id}
                      onChange={(e) => setForm({ ...form, access_key_id: e.target.value })}
                      placeholder={form.id ? "Leave blank to keep existing" : "AKIA…"}
                      spellCheck={false}
                      className="rounded-xl h-9 text-xs font-mono"
                    />
                  </div>
                  <div className="space-y-1.5">
                    <Label htmlFor="backup-secret-key" className="text-xs font-medium">
                      Secret Access Key
                    </Label>
                    <Input
                      id="backup-secret-key"
                      type="password"
                      value={form.secret_access_key}
                      onChange={(e) => setForm({ ...form, secret_access_key: e.target.value })}
                      placeholder={form.id ? "Leave blank to keep existing" : "Secret access key"}
                      className="rounded-xl h-9 text-xs font-mono"
                    />
                  </div>
                </div>
              )}
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div className="space-y-1.5">
                <Label htmlFor="backup-retention" className="text-xs font-medium">
                  Retain Latest Snapshots
                </Label>
                <Input
                  id="backup-retention"
                  type="number"
                  min={1}
                  max={365}
                  value={form.retention_max_backups}
                  onChange={(e) =>
                    setForm({
                      ...form,
                      retention_max_backups: Number(e.target.value) || 14,
                    })
                  }
                  onBlur={(e) => {
                    const parsed = Number.parseInt(e.target.value, 10);
                    setForm({
                      ...form,
                      retention_max_backups: Number.isNaN(parsed)
                        ? 14
                        : Math.max(1, Math.min(365, parsed)),
                    });
                  }}
                  className="rounded-xl h-9 text-xs"
                />
              </div>

              <div className="space-y-1.5">
                <Label htmlFor="backup-schedule-hours" className="text-xs font-medium">
                  Schedule Interval (Hours)
                </Label>
                <Input
                  id="backup-schedule-hours"
                  type="number"
                  min={1}
                  max={720}
                  disabled={!form.schedule_enabled}
                  value={form.schedule_interval_hours}
                  onChange={(e) =>
                    setForm({
                      ...form,
                      schedule_interval_hours: Number(e.target.value) || 24,
                    })
                  }
                  onBlur={(e) => {
                    const parsed = Number.parseInt(e.target.value, 10);
                    setForm({
                      ...form,
                      schedule_interval_hours: Number.isNaN(parsed)
                        ? 24
                        : Math.max(1, Math.min(720, parsed)),
                    });
                  }}
                  className="rounded-xl h-9 text-xs"
                />
              </div>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div className="flex items-center justify-between gap-2 rounded-xl border border-border/70 p-3">
                <Label htmlFor="backup-include-files" className="text-xs font-medium cursor-pointer">
                  Include Storage Files
                </Label>
                <Switch
                  id="backup-include-files"
                  checked={form.include_storage_files}
                  onCheckedChange={(checked) =>
                    setForm({ ...form, include_storage_files: Boolean(checked) })
                  }
                />
              </div>

              <div className="flex items-center justify-between gap-2 rounded-xl border border-border/70 p-3">
                <Label htmlFor="backup-enable-schedule" className="text-xs font-medium cursor-pointer">
                  Automated Schedule
                </Label>
                <Switch
                  id="backup-enable-schedule"
                  checked={form.schedule_enabled}
                  onCheckedChange={(checked) =>
                    setForm({ ...form, schedule_enabled: Boolean(checked) })
                  }
                />
              </div>

              <div className="flex items-center justify-between gap-2 rounded-xl border border-border/70 p-3">
                <Label htmlFor="backup-path-style" className="text-xs font-medium cursor-pointer">
                  Force S3 Path Style
                </Label>
                <Switch
                  id="backup-path-style"
                  checked={form.force_path_style}
                  onCheckedChange={(checked) =>
                    setForm({ ...form, force_path_style: Boolean(checked) })
                  }
                />
              </div>

              <div className="flex items-center justify-between gap-2 rounded-xl border border-border/70 p-3">
                <Label htmlFor="backup-default-target" className="text-xs font-medium cursor-pointer">
                  Set as Default Target
                </Label>
                <Switch
                  id="backup-default-target"
                  checked={form.is_default}
                  onCheckedChange={(checked) =>
                    setForm({ ...form, is_default: Boolean(checked) })
                  }
                />
              </div>
            </div>

            {displayError && <StatusBanner variant="error">{displayError}</StatusBanner>}
          </DialogBody>

          <DialogFooter className="mx-0 mb-0 p-4 bg-muted/30 border-t border-border">
            <Button
              type="button"
              variant="ghost"
              size="sm"
              onClick={() => onOpenChange(false)}
              disabled={saving}
              className="rounded-xl cursor-pointer"
            >
              Cancel
            </Button>
            <Button
              type="submit"
              size="sm"
              disabled={saving}
              className="rounded-xl cursor-pointer"
            >
              {saving ? (
                <>
                  <Loader2 className="w-3.5 h-3.5 mr-1.5 animate-spin" aria-hidden="true" />
                  Encrypting &amp; Saving…
                </>
              ) : form.id ? (
                "Save Target"
              ) : (
                "Add Target"
              )}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
