"use client";

import { useCallback, useEffect, useState } from "react";
import {
  AlertTriangle,
  Building2,
  Check,
  Copy,
  Loader2,
  Save,
  ShieldCheck,
  Sparkles,
  Trash2,
  UserPlus,
  Users,
} from "lucide-react";
import { useAuth } from "@/context/auth-context";
import { useWorkspace } from "@/context/workspace-context";
import { apiFetch } from "@/lib/api-client";
import { Avatar, AvatarFallback, AvatarImage } from "@/components/ui/avatar";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardFooter,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import type { WorkspaceMember, WorkspaceRole } from "@/types/rag-contracts";

const EMBEDDING_MODEL_OPTIONS = [
  { value: "", label: "Platform Default (Multilingual E5 Base · 768d)" },
  { value: "intfloat/multilingual-e5-base", label: "Multilingual E5 Base (Local · 768d)" },
  { value: "intfloat/multilingual-e5-small", label: "Multilingual E5 Small (Local · 384d)" },
  { value: "BAAI/bge-m3", label: "BGE-M3 (Local · 1024d · 8K ctx)" },
  { value: "BAAI/bge-small-en-v1.5", label: "BGE Small EN v1.5 (Local · 384d)" },
  { value: "sentence-transformers/all-MiniLM-L6-v2", label: "All-MiniLM-L6-v2 (Local · 384d)" },
  { value: "openai/text-embedding-3-small", label: "OpenAI text-embedding-3-small (Cloud · 1536d)" },
  { value: "openai/text-embedding-3-large", label: "OpenAI text-embedding-3-large (Cloud · 3072d)" },
  { value: "google/gemini-embedding-001", label: "Google Gemini Embedding 001 (Cloud · 3072d)" },
  { value: "cohere/embed-v4.0", label: "Cohere Embed v4.0 (Cloud · 1536d)" },
  { value: "voyage/voyage-3-large", label: "Voyage 3 Large (Cloud · 1024d)" },
  { value: "custom/openai-compatible", label: "Custom / Ollama / vLLM Embedding API" },
];

const GUARDRAIL_PRESET_OPTIONS = [
  { value: "balanced", label: "Balanced — Context-grounded with helpful tone" },
  { value: "strict_enterprise", label: "Strict Enterprise — Strict context-only & high abstention" },
  { value: "support_friendly", label: "Customer Support — Friendly escalation & citations" },
  { value: "compliance", label: "Strict Compliance — PII redaction & faithfulness checks" },
];

const PROMPT_VARIABLES = [
  "{{company_name}}",
  "{{kb_name}}",
  "{{assistant_name}}",
  "{{current_date}}",
  "{{response_language}}",
];

const ROLE_OPTIONS: WorkspaceRole[] = ["owner", "admin", "editor", "viewer"];

export function WorkspaceSettingsTab() {
  const { user, session, token } = useAuth();
  const authToken = token || session?.access_token || null;
  const {
    workspaces,
    activeWorkspace,
    activeRole,
    canAdmin,
    isOwner,
    isLoading,
    updateWorkspace,
    deleteWorkspace,
    refreshWorkspaces,
  } = useWorkspace();

  // Workspace profile fields
  const [wsName, setWsName] = useState("");
  const [wsSlug, setWsSlug] = useState("");
  const [profileSaving, setProfileSaving] = useState(false);
  const [profileFeedback, setProfileFeedback] = useState<{
    type: "success" | "error";
    message: string;
  } | null>(null);
  const [copiedId, setCopiedId] = useState(false);

  // Workspace AI Defaults fields
  const [companyName, setCompanyName] = useState("");
  const [defaultEmbeddingModelId, setDefaultEmbeddingModelId] = useState("");
  const [defaultGuardrailPreset, setDefaultGuardrailPreset] = useState("balanced");
  const [defaultSystemPrompt, setDefaultSystemPrompt] = useState("");
  const [aiSaving, setAiSaving] = useState(false);
  const [aiFeedback, setAiFeedback] = useState<{
    type: "success" | "error";
    message: string;
  } | null>(null);

  // Team members state
  const [members, setMembers] = useState<WorkspaceMember[]>([]);
  const [membersLoading, setMembersLoading] = useState(false);
  const [inviteEmail, setInviteEmail] = useState("");
  const [inviteRole, setInviteRole] = useState<WorkspaceRole>("viewer");
  const [inviting, setInviting] = useState(false);
  const [memberActionId, setMemberActionId] = useState<string | null>(null);
  const [teamFeedback, setTeamFeedback] = useState<{
    type: "success" | "error";
    message: string;
  } | null>(null);

  // Delete workspace modal state
  const [isDeleteWsOpen, setIsDeleteWsOpen] = useState(false);
  const [deleteWsConfirm, setDeleteWsConfirm] = useState("");
  const [isDeletingWs, setIsDeletingWs] = useState(false);
  const [deleteWsError, setDeleteWsError] = useState<string | null>(null);

  // Sync local form fields when active workspace switches
  useEffect(() => {
    if (!activeWorkspace) return;
    setWsName(activeWorkspace.name || "");
    setWsSlug(activeWorkspace.slug || "");
    const settings = activeWorkspace.settings || {};
    setCompanyName(typeof settings.company_name === "string" ? settings.company_name : "");
    setDefaultEmbeddingModelId(
      typeof settings.default_embedding_model_id === "string"
        ? settings.default_embedding_model_id
        : ""
    );
    setDefaultGuardrailPreset(
      typeof settings.default_guardrail_preset === "string" && settings.default_guardrail_preset
        ? settings.default_guardrail_preset
        : "balanced"
    );
    setDefaultSystemPrompt(
      typeof settings.default_system_prompt === "string" ? settings.default_system_prompt : ""
    );
    setProfileFeedback(null);
    setAiFeedback(null);
    setTeamFeedback(null);
  }, [activeWorkspace]);

  const loadMembers = useCallback(async () => {
    if (!activeWorkspace?.id || !authToken) {
      setMembers([]);
      return;
    }
    setMembersLoading(true);
    try {
      const data = await apiFetch<{ members: WorkspaceMember[] }>(
        `/api/workspaces/${activeWorkspace.id}/members`,
        {
          token: authToken,
          workspaceId: activeWorkspace.id,
        }
      );
      setMembers(Array.isArray(data?.members) ? data.members : []);
    } catch (err) {
      setTeamFeedback({
        type: "error",
        message: err instanceof Error ? err.message : "Failed to load team members.",
      });
    } finally {
      setMembersLoading(false);
    }
  }, [activeWorkspace?.id, authToken]);

  useEffect(() => {
    void loadMembers();
  }, [loadMembers]);

  const handleCopyWorkspaceId = async () => {
    if (!activeWorkspace?.id) return;
    try {
      await navigator.clipboard.writeText(activeWorkspace.id);
      setCopiedId(true);
      setTimeout(() => setCopiedId(false), 1800);
    } catch {
      // Ignore clipboard failures in restricted contexts
    }
  };

  const handleSaveProfile = async () => {
    if (!activeWorkspace || !canAdmin) return;
    setProfileSaving(true);
    setProfileFeedback(null);
    try {
      await updateWorkspace(activeWorkspace.id, {
        name: wsName.trim(),
        slug: wsSlug.trim(),
      });
      setProfileFeedback({
        type: "success",
        message: "Workspace profile updated.",
      });
    } catch (err) {
      setProfileFeedback({
        type: "error",
        message: err instanceof Error ? err.message : "Failed to update workspace.",
      });
    } finally {
      setProfileSaving(false);
    }
  };

  const handleSaveAiDefaults = async () => {
    if (!activeWorkspace || !canAdmin) return;
    setAiSaving(true);
    setAiFeedback(null);
    try {
      await updateWorkspace(activeWorkspace.id, {
        settings: {
          company_name: companyName.trim(),
          default_embedding_model_id: defaultEmbeddingModelId || null,
          default_guardrail_preset: defaultGuardrailPreset || null,
          default_system_prompt: defaultSystemPrompt.trim() || null,
        },
      });
      setAiFeedback({
        type: "success",
        message: "Workspace AI defaults saved. New Knowledge Bases will inherit these settings.",
      });
    } catch (err) {
      setAiFeedback({
        type: "error",
        message: err instanceof Error ? err.message : "Failed to save AI defaults.",
      });
    } finally {
      setAiSaving(false);
    }
  };

  const handleInviteMember = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!activeWorkspace || !canAdmin || !authToken) return;
    const trimmedEmail = inviteEmail.trim();
    if (!trimmedEmail) return;

    setInviting(true);
    setTeamFeedback(null);
    try {
      await apiFetch(`/api/workspaces/${activeWorkspace.id}/members`, {
        method: "POST",
        token: authToken,
        workspaceId: activeWorkspace.id,
        json: { email: trimmedEmail, role: inviteRole },
      });
      setInviteEmail("");
      setInviteRole("viewer");
      setTeamFeedback({
        type: "success",
        message: `Added ${trimmedEmail} to ${activeWorkspace.name}.`,
      });
      await Promise.all([loadMembers(), refreshWorkspaces(activeWorkspace.id)]);
    } catch (err) {
      setTeamFeedback({
        type: "error",
        message: err instanceof Error ? err.message : "Failed to add team member.",
      });
    } finally {
      setInviting(false);
    }
  };

  const handleRoleChange = async (memberUserId: string, nextRole: WorkspaceRole) => {
    if (!activeWorkspace || !canAdmin || !authToken) return;
    setMemberActionId(memberUserId);
    setTeamFeedback(null);
    try {
      await apiFetch(`/api/workspaces/${activeWorkspace.id}/members/${memberUserId}`, {
        method: "PATCH",
        token: authToken,
        workspaceId: activeWorkspace.id,
        json: { role: nextRole },
      });
      setTeamFeedback({ type: "success", message: "Member role updated." });
      await Promise.all([loadMembers(), refreshWorkspaces(activeWorkspace.id)]);
    } catch (err) {
      setTeamFeedback({
        type: "error",
        message: err instanceof Error ? err.message : "Failed to update member role.",
      });
    } finally {
      setMemberActionId(null);
    }
  };

  const handleRemoveMember = async (memberUserId: string, memberEmail?: string) => {
    if (!activeWorkspace || !authToken) return;
    setMemberActionId(memberUserId);
    setTeamFeedback(null);
    try {
      await apiFetch(`/api/workspaces/${activeWorkspace.id}/members/${memberUserId}`, {
        method: "DELETE",
        token: authToken,
        workspaceId: activeWorkspace.id,
      });
      setTeamFeedback({
        type: "success",
        message:
          memberUserId === user?.id
            ? "You left the workspace."
            : `Removed ${memberEmail || "member"} from workspace.`,
      });
      await Promise.all([loadMembers(), refreshWorkspaces()]);
    } catch (err) {
      setTeamFeedback({
        type: "error",
        message: err instanceof Error ? err.message : "Failed to remove member.",
      });
    } finally {
      setMemberActionId(null);
    }
  };

  const handleDeleteWorkspace = async () => {
    if (!activeWorkspace || !isOwner || deleteWsConfirm !== activeWorkspace.name) return;
    setIsDeletingWs(true);
    setDeleteWsError(null);
    try {
      await deleteWorkspace(activeWorkspace.id);
      setIsDeleteWsOpen(false);
      setDeleteWsConfirm("");
    } catch (err) {
      setDeleteWsError(
        err instanceof Error ? err.message : "Failed to delete workspace."
      );
    } finally {
      setIsDeletingWs(false);
    }
  };

  if (isLoading && !activeWorkspace) {
    return (
      <div className="flex items-center justify-center py-16 text-muted-foreground gap-2">
        <Loader2 className="w-5 h-5 animate-spin text-primary" />
        <span className="text-sm">Loading workspace settings...</span>
      </div>
    );
  }

  if (!activeWorkspace) {
    return (
      <Card className="bg-card border border-border rounded-2xl">
        <CardContent className="p-6 text-sm text-muted-foreground">
          No active workspace found. Use the workspace switcher in the header to create one.
        </CardContent>
      </Card>
    );
  }

  return (
    <div className="space-y-4 sm:space-y-6">
      {/* Card 1: Workspace Profile */}
      <Card className="bg-card border border-border shadow-sm rounded-2xl overflow-hidden">
        <CardHeader className="border-b border-border px-4 py-3.5 sm:px-6 sm:py-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <CardTitle className="flex items-center gap-2 text-foreground font-semibold text-base sm:text-lg">
                <Building2 className="w-4 h-4 sm:w-5 sm:h-5 text-primary" />
                Workspace Profile
              </CardTitle>
              <CardDescription className="text-muted-foreground text-xs sm:text-sm mt-0.5">
                Tenant identity, URL slug, and access level for the active workspace.
              </CardDescription>
            </div>
            <div className="flex items-center gap-2">
              <Badge variant="secondary" className="capitalize">
                {activeWorkspace.plan_tier} Plan
              </Badge>
              {activeRole && (
                <Badge variant="outline" className="capitalize">
                  Role: {activeRole}
                </Badge>
              )}
            </div>
          </div>
        </CardHeader>

        <CardContent className="p-4 sm:p-6 space-y-5">
          <div className="grid grid-cols-1 md:grid-cols-2 gap-5">
            <div className="space-y-2">
              <label htmlFor="ws-profile-name" className="text-sm font-medium text-foreground">
                Workspace Name
              </label>
              <Input
                id="ws-profile-name"
                value={wsName}
                onChange={(e) => setWsName(e.target.value)}
                disabled={!canAdmin || profileSaving}
                className="rounded-xl h-10"
              />
            </div>

            <div className="space-y-2">
              <label htmlFor="ws-profile-slug" className="text-sm font-medium text-foreground">
                Workspace Slug
              </label>
              <Input
                id="ws-profile-slug"
                value={wsSlug}
                onChange={(e) => setWsSlug(e.target.value)}
                disabled={!canAdmin || profileSaving}
                className="rounded-xl h-10 font-mono text-xs"
              />
            </div>
          </div>

          <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl bg-muted/35 border border-border/60 px-3.5 py-2.5">
            <div className="min-w-0">
              <p className="text-[11px] uppercase tracking-wider text-muted-foreground font-medium">
                Workspace ID (x-workspace-id)
              </p>
              <p className="text-xs font-mono text-foreground truncate mt-0.5">
                {activeWorkspace.id}
              </p>
            </div>
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={handleCopyWorkspaceId}
              className="rounded-xl h-8 text-xs cursor-pointer shrink-0"
            >
              {copiedId ? (
                <>
                  <Check className="w-3.5 h-3.5 mr-1 text-emerald-500" />
                  Copied
                </>
              ) : (
                <>
                  <Copy className="w-3.5 h-3.5 mr-1" />
                  Copy ID
                </>
              )}
            </Button>
          </div>
        </CardContent>

        <CardFooter className="border-t border-border px-6 py-4 flex flex-wrap items-center justify-between gap-3 bg-card/50">
          <div className="text-xs text-muted-foreground">
            {profileFeedback ? (
              <span
                className={
                  profileFeedback.type === "success"
                    ? "text-emerald-600 dark:text-emerald-400 font-medium"
                    : "text-destructive font-medium"
                }
              >
                {profileFeedback.message}
              </span>
            ) : canAdmin ? (
              "Only workspace owners and admins can update workspace settings."
            ) : (
              "Read-only view — contact a workspace admin or owner to modify settings."
            )}
          </div>
          {canAdmin && (
            <Button
              type="button"
              onClick={handleSaveProfile}
              disabled={profileSaving || wsName.trim().length < 2}
              className="rounded-xl h-9 px-4 cursor-pointer"
            >
              {profileSaving ? (
                <Loader2 className="w-4 h-4 mr-2 animate-spin" />
              ) : (
                <Save className="w-4 h-4 mr-2" />
              )}
              Save Workspace
            </Button>
          )}
        </CardFooter>
      </Card>

      {/* Card 2: Workspace AI Defaults */}
      <Card className="bg-card border border-border shadow-sm rounded-2xl overflow-hidden">
        <CardHeader className="border-b border-border px-4 py-3.5 sm:px-6 sm:py-4">
          <CardTitle className="flex items-center gap-2 text-foreground font-semibold text-base sm:text-lg">
            <Sparkles className="w-4 h-4 sm:w-5 sm:h-5 text-primary" />
            Workspace AI Defaults
          </CardTitle>
          <CardDescription className="text-muted-foreground text-xs sm:text-sm">
            Baseline company branding, default embedding model, guardrail preset, and system prompt inherited by newly created Knowledge Bases.
          </CardDescription>
        </CardHeader>

        <CardContent className="p-4 sm:p-6 space-y-5">
          <div className="grid grid-cols-1 md:grid-cols-2 gap-5">
            <div className="space-y-2">
              <label htmlFor="ws-ai-company" className="text-sm font-medium text-foreground">
                Company / Brand Name
              </label>
              <Input
                id="ws-ai-company"
                value={companyName}
                onChange={(e) => setCompanyName(e.target.value)}
                placeholder="e.g. Acme Corporation"
                disabled={!canAdmin || aiSaving}
                className="rounded-xl h-10"
              />
            </div>

            <div className="space-y-2">
              <label htmlFor="ws-ai-guardrail" className="text-sm font-medium text-foreground">
                Default Guardrail Preset
              </label>
              <select
                id="ws-ai-guardrail"
                value={defaultGuardrailPreset}
                onChange={(e) => setDefaultGuardrailPreset(e.target.value)}
                disabled={!canAdmin || aiSaving}
                className="w-full h-10 rounded-xl border border-border bg-background px-3 text-sm text-foreground focus:outline-none focus:ring-2 focus:ring-primary/30 disabled:opacity-60"
              >
                {GUARDRAIL_PRESET_OPTIONS.map((opt) => (
                  <option key={opt.value} value={opt.value}>
                    {opt.label}
                  </option>
                ))}
              </select>
            </div>
          </div>

          <div className="space-y-2">
            <label htmlFor="ws-ai-embed" className="text-sm font-medium text-foreground">
              Default Embedding Model
            </label>
            <select
              id="ws-ai-embed"
              value={defaultEmbeddingModelId}
              onChange={(e) => setDefaultEmbeddingModelId(e.target.value)}
              disabled={!canAdmin || aiSaving}
              className="w-full h-10 rounded-xl border border-border bg-background px-3 text-sm text-foreground focus:outline-none focus:ring-2 focus:ring-primary/30 disabled:opacity-60"
            >
              {EMBEDDING_MODEL_OPTIONS.map((opt) => (
                <option key={opt.value || "default"} value={opt.value}>
                  {opt.label}
                </option>
              ))}
            </select>
          </div>

          <div className="space-y-2">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <label htmlFor="ws-ai-prompt" className="text-sm font-medium text-foreground">
                Default System Prompt Template
              </label>
              <span className="text-[11px] text-muted-foreground">
                {defaultSystemPrompt.length} / 8,000 chars
              </span>
            </div>
            <textarea
              id="ws-ai-prompt"
              rows={4}
              value={defaultSystemPrompt}
              onChange={(e) => setDefaultSystemPrompt(e.target.value)}
              disabled={!canAdmin || aiSaving}
              placeholder="You are a helpful, accurate AI knowledge assistant for {{company_name}}. Answer using ONLY the provided knowledge base excerpts and cite sources clearly."
              className="w-full rounded-xl border border-border bg-background/60 p-3 text-sm text-foreground placeholder:text-muted-foreground focus:outline-none focus:ring-2 focus:ring-primary/30 disabled:opacity-60 resize-y"
            />
            <div className="flex flex-wrap items-center gap-1.5">
              <span className="text-[11px] text-muted-foreground mr-1">Insert variable:</span>
              {PROMPT_VARIABLES.map((tokenStr) => (
                <button
                  key={tokenStr}
                  type="button"
                  disabled={!canAdmin || aiSaving}
                  onClick={() =>
                    setDefaultSystemPrompt((prev) =>
                      prev ? `${prev} ${tokenStr}` : tokenStr
                    )
                  }
                  className="text-[11px] font-mono px-2 py-0.5 rounded-md border border-border bg-muted/50 hover:bg-accent text-foreground transition-colors cursor-pointer disabled:opacity-50"
                >
                  {tokenStr}
                </button>
              ))}
            </div>
          </div>
        </CardContent>

        <CardFooter className="border-t border-border px-6 py-4 flex flex-wrap items-center justify-between gap-3 bg-card/50">
          <div className="text-xs text-muted-foreground">
            {aiFeedback ? (
              <span
                className={
                  aiFeedback.type === "success"
                    ? "text-emerald-600 dark:text-emerald-400 font-medium"
                    : "text-destructive font-medium"
                }
              >
                {aiFeedback.message}
              </span>
            ) : (
              "Individual Knowledge Bases can override these defaults anytime."
            )}
          </div>
          {canAdmin && (
            <Button
              type="button"
              onClick={handleSaveAiDefaults}
              disabled={aiSaving}
              className="rounded-xl h-9 px-4 cursor-pointer"
            >
              {aiSaving ? (
                <Loader2 className="w-4 h-4 mr-2 animate-spin" />
              ) : (
                <Save className="w-4 h-4 mr-2" />
              )}
              Save AI Defaults
            </Button>
          )}
        </CardFooter>
      </Card>

      {/* Card 3: Team Members & RBAC */}
      <Card className="bg-card border border-border shadow-sm rounded-2xl overflow-hidden">
        <CardHeader className="border-b border-border px-4 py-3.5 sm:px-6 sm:py-4">
          <CardTitle className="flex items-center gap-2 text-foreground font-semibold text-base sm:text-lg">
            <Users className="w-4 h-4 sm:w-5 sm:h-5 text-primary" />
            Team Members &amp; Roles
          </CardTitle>
          <CardDescription className="text-muted-foreground text-xs sm:text-sm">
            Role-based access enforced in PostgreSQL RLS and the API gateway (owner, admin, editor, viewer).
          </CardDescription>
        </CardHeader>

        <CardContent className="p-4 sm:p-6 space-y-5">
          {canAdmin && (
            <form
              onSubmit={handleInviteMember}
              className="flex flex-col sm:flex-row gap-2.5 p-3.5 rounded-xl bg-muted/30 border border-border/60"
            >
              <Input
                type="email"
                value={inviteEmail}
                onChange={(e) => setInviteEmail(e.target.value)}
                placeholder="teammate@company.com (registered VectraForge account)"
                required
                disabled={inviting}
                className="flex-1 rounded-xl h-10 bg-background"
              />
              <select
                value={inviteRole}
                onChange={(e) => setInviteRole(e.target.value as WorkspaceRole)}
                disabled={inviting}
                aria-label="Member role"
                className="h-10 rounded-xl border border-border bg-background px-3 text-sm text-foreground capitalize focus:outline-none focus:ring-2 focus:ring-primary/30 sm:w-36"
              >
                {ROLE_OPTIONS.filter((r) => isOwner || r !== "owner").map((r) => (
                  <option key={r} value={r}>
                    {r}
                  </option>
                ))}
              </select>
              <Button
                type="submit"
                disabled={inviting || !inviteEmail.trim()}
                className="rounded-xl h-10 px-4 cursor-pointer shrink-0"
              >
                {inviting ? (
                  <Loader2 className="w-4 h-4 mr-1.5 animate-spin" />
                ) : (
                  <UserPlus className="w-4 h-4 mr-1.5" />
                )}
                Add Member
              </Button>
            </form>
          )}

          {teamFeedback && (
            <div
              className={`text-xs font-medium px-3 py-2 rounded-xl border ${
                teamFeedback.type === "success"
                  ? "bg-emerald-500/10 border-emerald-500/30 text-emerald-700 dark:text-emerald-300"
                  : "bg-destructive/10 border-destructive/30 text-destructive"
              }`}
            >
              {teamFeedback.message}
            </div>
          )}

          {membersLoading ? (
            <div className="flex items-center gap-2 py-6 justify-center text-muted-foreground text-sm">
              <Loader2 className="w-4 h-4 animate-spin" />
              Loading team members...
            </div>
          ) : (
            <div className="divide-y divide-border/70 border border-border/70 rounded-xl overflow-hidden">
              {members.map((member) => {
                const isSelf = member.user_id === user?.id;
                const displayName =
                  member.full_name || member.email?.split("@")[0] || "Member";
                const initials = displayName
                  .split(" ")
                  .filter(Boolean)
                  .map((p) => p[0])
                  .slice(0, 2)
                  .join("")
                  .toUpperCase();
                const canChangeRole =
                  canAdmin && (isOwner || member.role !== "owner");
                const canRemove =
                  isSelf || (canAdmin && (isOwner || member.role !== "owner"));
                const isBusy = memberActionId === member.user_id;

                return (
                  <div
                    key={member.user_id}
                    className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 p-3.5 bg-card"
                  >
                    <div className="flex items-center gap-3 min-w-0">
                      <Avatar className="h-9 w-9 border border-border shrink-0">
                        <AvatarImage src={member.avatar_url || undefined} alt={displayName} />
                        <AvatarFallback className="bg-primary/10 text-primary text-xs font-semibold">
                          {initials || "U"}
                        </AvatarFallback>
                      </Avatar>
                      <div className="min-w-0">
                        <div className="flex items-center gap-2">
                          <p className="text-sm font-medium text-foreground truncate">
                            {displayName}
                          </p>
                          {isSelf && (
                            <Badge variant="secondary" className="text-[10px] h-4 px-1.5">
                              You
                            </Badge>
                          )}
                        </div>
                        <p className="text-xs text-muted-foreground truncate">
                          {member.email}
                        </p>
                      </div>
                    </div>

                    <div className="flex items-center gap-2 self-end sm:self-center">
                      {canChangeRole ? (
                        <select
                          value={member.role}
                          disabled={isBusy}
                          aria-label={`Change role for ${displayName}`}
                          onChange={(e) =>
                            handleRoleChange(
                              member.user_id,
                              e.target.value as WorkspaceRole
                            )
                          }
                          className="h-8 rounded-lg border border-border bg-background px-2.5 text-xs text-foreground capitalize focus:outline-none focus:ring-2 focus:ring-primary/30"
                        >
                          {ROLE_OPTIONS.filter(
                            (r) => isOwner || r !== "owner"
                          ).map((r) => (
                            <option key={r} value={r}>
                              {r}
                            </option>
                          ))}
                        </select>
                      ) : (
                        <Badge variant="outline" className="capitalize">
                          <ShieldCheck className="w-3 h-3 mr-1" />
                          {member.role}
                        </Badge>
                      )}

                      {canRemove && (
                        <Button
                          type="button"
                          variant="ghost"
                          size="sm"
                          disabled={isBusy}
                          onClick={() =>
                            handleRemoveMember(member.user_id, member.email)
                          }
                          className="h-8 px-2.5 text-xs text-muted-foreground hover:text-destructive hover:bg-destructive/10 rounded-lg cursor-pointer"
                        >
                          {isBusy ? (
                            <Loader2 className="w-3.5 h-3.5 animate-spin" />
                          ) : isSelf ? (
                            "Leave"
                          ) : (
                            <Trash2 className="w-3.5 h-3.5" />
                          )}
                        </Button>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </CardContent>
      </Card>

      {/* Card 4: Owner-Only Workspace Danger Zone */}
      {isOwner && (
        <div className="bg-destructive/[0.04] border border-destructive/25 shadow-xs rounded-2xl p-5 sm:p-6">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
            <div className="flex items-start sm:items-center gap-3 min-w-0">
              <AlertTriangle className="w-5 h-5 text-destructive shrink-0 mt-0.5 sm:mt-0" />
              <div className="min-w-0 space-y-0.5">
                <div className="flex items-center gap-2">
                  <span className="text-xs sm:text-sm font-semibold text-destructive">
                    Workspace Danger Zone
                  </span>
                  <span className="text-[11px] text-muted-foreground">•</span>
                  <span className="text-xs sm:text-sm font-medium text-foreground">
                    Delete Workspace
                  </span>
                </div>
                <p className="text-xs text-muted-foreground leading-relaxed">
                  Permanently deletes <strong>{activeWorkspace.name}</strong>, all its Knowledge Bases, uploaded documents, vector chunks, LLM connections, and API keys.
                </p>
              </div>
            </div>
            <Button
              type="button"
              variant="destructive"
              size="sm"
              onClick={() => {
                setDeleteWsConfirm("");
                setDeleteWsError(null);
                setIsDeleteWsOpen(true);
              }}
              className="rounded-xl h-9 px-4 text-xs font-semibold shrink-0 cursor-pointer self-start sm:self-center"
            >
              <Trash2 className="w-3.5 h-3.5 mr-1.5" />
              Delete Workspace
            </Button>
          </div>
        </div>
      )}

      {/* Delete Workspace Confirmation Dialog */}
      <Dialog open={isDeleteWsOpen} onOpenChange={setIsDeleteWsOpen}>
        <DialogContent className="sm:max-w-md p-0 overflow-hidden bg-card border-border rounded-2xl">
          <DialogHeader className="p-5 pb-4 border-b border-border/60">
            <div className="flex items-center gap-3">
              <AlertTriangle className="w-5 h-5 text-destructive shrink-0" />
              <div>
                <DialogTitle className="text-base font-semibold text-destructive">
                  Delete Workspace
                </DialogTitle>
                <DialogDescription className="text-xs text-muted-foreground mt-0.5">
                  This permanently purges all workspace files and vector indexes.
                </DialogDescription>
              </div>
            </div>
          </DialogHeader>

          <div className="p-5 space-y-4">
            {workspaces.length <= 1 && (
              <p className="text-xs text-amber-600 dark:text-amber-400 bg-amber-500/10 border border-amber-500/30 rounded-xl p-3">
                This is your only workspace. Deleting it will automatically create a fresh empty default workspace.
              </p>
            )}
            <div className="space-y-2 bg-destructive/10 p-4 rounded-xl text-destructive text-xs">
              <p className="font-semibold">
                Type <span className="underline font-mono">{activeWorkspace.name}</span> to confirm:
              </p>
              <Input
                value={deleteWsConfirm}
                onChange={(e) => setDeleteWsConfirm(e.target.value)}
                placeholder={activeWorkspace.name}
                className="h-9 bg-background border-destructive/30 rounded-xl text-foreground"
              />
            </div>
            {deleteWsError && (
              <p className="text-xs font-medium text-destructive">{deleteWsError}</p>
            )}
          </div>

          <div className="p-4 bg-muted/30 border-t border-border flex items-center justify-end gap-2.5">
            <Button
              type="button"
              variant="ghost"
              size="sm"
              onClick={() => setIsDeleteWsOpen(false)}
              disabled={isDeletingWs}
              className="rounded-xl text-xs cursor-pointer"
            >
              Cancel
            </Button>
            <Button
              type="button"
              variant="destructive"
              size="sm"
              disabled={deleteWsConfirm !== activeWorkspace.name || isDeletingWs}
              onClick={handleDeleteWorkspace}
              className="rounded-xl text-xs font-semibold cursor-pointer"
            >
              {isDeletingWs ? (
                <>
                  <Loader2 className="w-3.5 h-3.5 mr-1.5 animate-spin" />
                  Deleting...
                </>
              ) : (
                <>
                  <Trash2 className="w-3.5 h-3.5 mr-1.5" />
                  Permanently Delete
                </>
              )}
            </Button>
          </div>
        </DialogContent>
      </Dialog>
    </div>
  );
}
