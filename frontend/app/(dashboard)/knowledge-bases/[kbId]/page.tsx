"use client";

import { Suspense } from "react";
import dynamic from "next/dynamic";
import Link from "next/link";
import { useParams } from "next/navigation";
import {
  AlertTriangle,
  ArrowLeft,
  Cpu,
  FileText,
  FlaskConical,
  Layers,
  Loader2,
  MessageSquare,
  ShieldCheck,
  Sliders,
  Sparkles,
  Trash2,
} from "lucide-react";
import {
  PageHeader,
  PageShell,
  ReadOnlyNotice,
  StatusBanner,
} from "@/components/layout/page-shell";
import { KbDocumentsTab } from "@/components/knowledge-bases/kb-documents-tab";
import { DocumentMetadataDialog } from "@/components/knowledge-bases/document-metadata-dialog";
import { KbChunkInspectorTab } from "@/components/knowledge-bases/kb-chunk-inspector-tab";
import { KbInheritanceBar } from "@/components/knowledge-bases/kb-inheritance-bar";
import { KbProfilesTab } from "@/components/knowledge-bases/kb-profiles-tab";
import { KbRetrievalLlmTab } from "@/components/knowledge-bases/kb-retrieval-llm-tab";
import { KbIndexingTab } from "@/components/knowledge-bases/kb-indexing-tab";
import { KbStudioDialogs } from "@/components/knowledge-bases/kb-studio-dialogs";
import { useKbStudio } from "@/components/knowledge-bases/use-kb-studio";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { resolveKbDisplayStatus } from "@/lib/team-ops";

const GuardrailsSafetyTab = dynamic(
  () =>
    import("@/components/knowledge-bases/guardrails-safety-tab").then(
      (mod) => mod.GuardrailsSafetyTab
    ),
  {
    ssr: false,
    loading: () => (
      <div className="flex items-center justify-center gap-2 py-10 text-xs text-muted-foreground">
        <Loader2 className="size-4 animate-spin text-primary" aria-hidden="true" />
        Loading guardrails editor…
      </div>
    ),
  }
);

const PromptPersonaTab = dynamic(
  () =>
    import("@/components/knowledge-bases/prompt-persona-tab").then(
      (mod) => mod.PromptPersonaTab
    ),
  {
    ssr: false,
    loading: () => (
      <div className="flex items-center justify-center gap-2 py-10 text-xs text-muted-foreground">
        <Loader2 className="size-4 animate-spin text-primary" aria-hidden="true" />
        Loading prompt editor…
      </div>
    ),
  }
);

const KbEvalStudioTab = dynamic(
  () =>
    import("@/components/knowledge-bases/eval-studio/kb-eval-studio-tab").then(
      (mod) => mod.KbEvalStudioTab
    ),
  {
    ssr: false,
    loading: () => (
      <div className="flex items-center justify-center gap-2 py-10 text-xs text-muted-foreground">
        <Loader2 className="size-4 animate-spin text-primary" aria-hidden="true" />
        Loading Eval Studio…
      </div>
    ),
  }
);

function KnowledgeBaseDetailContent() {
  const params = useParams<{ kbId: string }>();
  const kbId = String(params?.kbId || "");
  const studio = useKbStudio(kbId);

  if (studio.loadingKb && !studio.kb) {
    return (
      <PageShell width="wide">
        <div className="flex items-center justify-center gap-2 py-20 text-muted-foreground">
          <Loader2 className="size-4 animate-spin text-primary" aria-hidden="true" />
          <span className="text-sm">Loading Knowledge Base Studio…</span>
        </div>
      </PageShell>
    );
  }

  if (studio.kbError || !studio.kb) {
    return (
      <PageShell width="wide">
        <div className="flex flex-col items-center justify-center px-4 py-20 text-center">
          <AlertTriangle className="mb-2 size-7 text-destructive" aria-hidden="true" />
          <h1 className="text-base font-semibold text-foreground">
            Unable to load Knowledge Base
          </h1>
          <p className="mt-1 max-w-md text-xs text-muted-foreground">
            {studio.kbError ||
              "This Knowledge Base may have been deleted or belongs to another workspace."}
          </p>
          <Button
            variant="outline"
            size="sm"
            className="mt-4"
            render={<Link href="/knowledge-bases" />}
          >
            <ArrowLeft aria-hidden="true" />
            <span>Back to Knowledge Bases</span>
          </Button>
        </div>
      </PageShell>
    );
  }

  const { kb } = studio;
  const kbDisplay = resolveKbDisplayStatus(kb, studio.inProgressDocCount);
  const isReindexing = kbDisplay.state === "reindexing";
  const isIngesting = kbDisplay.state === "ingesting";
  const modelMaxTokens = kb.embedding_model_max_tokens || 512;
  const wsDefaults = kb.workspace_rag_defaults || {};
  const resolvedDefaultLlmId =
    studio.defaultLlmId ||
    kb.effective_config?.default_llm_connection_id ||
    kb.default_llm_connection_id ||
    wsDefaults.llm?.default_llm_connection_id ||
    null;
  const activeLlmConn =
    (resolvedDefaultLlmId
      ? studio.chatConnections.find((c) => c.id === resolvedDefaultLlmId)
      : null) || studio.chatConnections.find((c) => c.is_default);

  return (
    <PageShell width="wide">
      <PageHeader
        title={kb.name}
        description={kb.description || undefined}
        backHref="/knowledge-bases"
        backLabel="All Knowledge Bases"
        badge={
          <div className="flex flex-wrap items-center gap-1.5">
            <Badge variant="outline" className="font-mono">
              <Cpu aria-hidden="true" />
              {kb.embedding_model_id} &middot; {kb.embedding_dim}d
            </Badge>
            <Badge variant="secondary" className="font-mono">
              v{kb.active_index_version}
            </Badge>
            {isReindexing ? (
              <Badge variant="warning">
                <Loader2 className="animate-spin" aria-hidden="true" />
                Re-indexing {kbDisplay.progress}%
              </Badge>
            ) : isIngesting ? (
              <Badge variant="info">
                <Loader2 className="animate-spin" aria-hidden="true" />
                Ingesting ({kbDisplay.processingCount})
              </Badge>
            ) : (
              <Badge variant="success">Ready</Badge>
            )}
            {studio.hasUnsavedChanges && <Badge variant="warning">Unsaved changes</Badge>}
          </div>
        }
        actions={
          <>
            <Button size="sm" render={<Link href={`/playground?kb=${kb.id}`} />}>
              <MessageSquare aria-hidden="true" />
              <span>Open in Playground</span>
            </Button>
            {studio.canEdit && (
              <Button
                type="button"
                variant="outline"
                size="icon-sm"
                aria-label="Delete knowledge base"
                onClick={() => {
                  studio.setDeleteKbConfirm("");
                  studio.setIsDeleteKbOpen(true);
                }}
                className="cursor-pointer text-destructive hover:bg-destructive/10 hover:text-destructive"
              >
                <Trash2 aria-hidden="true" />
              </Button>
            )}
          </>
        }
      />

      {!studio.canEdit && (
        <ReadOnlyNotice
          roleLabel={studio.activeRole}
          scope="knowledge base documents and configuration"
        />
      )}

      {isReindexing && (
        <div className="space-y-2 rounded-lg border border-gold/30 bg-gold-soft px-4 py-3">
          <div className="flex items-center justify-between gap-2 text-xs font-medium text-foreground">
            <span className="flex items-center gap-2">
              <Loader2 className="size-3.5 shrink-0 animate-spin text-gold" aria-hidden="true" />
              Zero-downtime re-indexing in progress; live queries remain active on v
              {kb.active_index_version}. Uploads and deletes are temporarily paused.
            </span>
            <span className="font-mono text-gold tabular-nums">{kb.reindex_progress}%</span>
          </div>
          <div className="h-1.5 w-full overflow-hidden rounded-full bg-gold/20">
            <div
              className="h-full bg-gold transition-[width] duration-300"
              style={{ width: `${Math.max(4, kb.reindex_progress)}%` }}
            />
          </div>
        </div>
      )}

      {kb.last_reindex_error && (
        <StatusBanner variant="error" title="Last re-index rolled back safely">
          {kb.last_reindex_error}
        </StatusBanner>
      )}

      {studio.kbWarnings.length > 0 && (
        <StatusBanner variant="warning">{studio.kbWarnings[0].message}</StatusBanner>
      )}

      <Tabs value={studio.activeTab} onValueChange={studio.setActiveTab}>
        <TabsList aria-label="Knowledge base studio sections">
          <TabsTrigger value="documents">
            <FileText aria-hidden="true" />
            Documents ({studio.documents.length})
          </TabsTrigger>
          <TabsTrigger value="profiles">
            <Layers aria-hidden="true" />
            Content Profiles ({studio.profiles.length})
          </TabsTrigger>
          <TabsTrigger value="chunks">
            <Layers aria-hidden="true" />
            Chunk Inspector ({(kb.chunk_count ?? 0).toLocaleString()})
          </TabsTrigger>
          <TabsTrigger value="prompt">
            <Sparkles aria-hidden="true" />
            Prompt &amp; Persona
          </TabsTrigger>
          <TabsTrigger value="guardrails">
            <ShieldCheck aria-hidden="true" />
            Guardrails &amp; Safety
          </TabsTrigger>
          <TabsTrigger value="retrieval">
            <Sliders aria-hidden="true" />
            Retrieval &amp; LLM
          </TabsTrigger>
          <TabsTrigger value="indexing">
            <Cpu aria-hidden="true" />
            Indexing &amp; Processing
          </TabsTrigger>
          <TabsTrigger value="eval">
            <FlaskConical aria-hidden="true" />
            Eval Studio
          </TabsTrigger>
        </TabsList>

        <TabsContent value="documents">
          <KbDocumentsTab
            canEdit={studio.canEdit}
            isReindexing={isReindexing}
            documents={studio.documents}
            filteredDocuments={studio.filteredDocuments}
            freshnessFilter={studio.freshnessFilter}
            onFreshnessFilterChange={studio.setFreshnessFilter}
            freshnessCounts={studio.freshnessCounts}
            selectedDocIds={studio.selectedDocIds}
            onToggleSelectDoc={studio.toggleSelectDoc}
            onToggleSelectAllFiltered={studio.toggleSelectAllFiltered}
            onClearSelectedDocs={studio.clearSelectedDocs}
            bulkActionBusy={studio.bulkActionBusy}
            onBulkAction={studio.handleBulkDocumentAction}
            onEditMetadata={studio.setEditingMetaDoc}
            loadingDocs={studio.loadingDocs}
            docSearch={studio.docSearch}
            onDocSearchChange={studio.setDocSearch}
            uploading={studio.uploading}
            uploadProgress={studio.uploadProgress}
            uploadFeedback={studio.uploadFeedback}
            isDragActive={studio.isDragActive}
            onDragActiveChange={studio.setIsDragActive}
            replaceDuplicates={studio.replaceDuplicates}
            onReplaceDuplicatesChange={studio.setReplaceDuplicates}
            profiles={studio.profiles}
            uploadProfileRef={studio.uploadProfileRef}
            onUploadProfileRefChange={studio.setUploadProfileRef}
            metadataTags={studio.metadataTags}
            onMetadataTagsChange={studio.setMetadataTags}
            expandedWarningDocId={studio.expandedWarningDocId}
            onToggleWarningDocId={studio.setExpandedWarningDocId}
            onUploadFiles={studio.handleUploadFiles}
            onRefreshDocuments={() => studio.loadDocuments(false)}
            onPreviewDoc={studio.setPreviewDoc}
            onInspectChunks={(docId) => {
              studio.setInspectDocId(docId);
              studio.setChunkPage(1);
              studio.setActiveTab("chunks");
            }}
            onDeleteDoc={studio.setDeletingDoc}
          />
        </TabsContent>

        <TabsContent value="profiles">
          <KbProfilesTab
            canEdit={studio.canEdit}
            profiles={studio.profiles}
            loading={studio.loadingProfiles}
            onCreateProfile={studio.handleCreateProfile}
            onUpdateProfile={studio.handleUpdateProfile}
            onDeleteProfile={studio.handleDeleteProfile}
          />
        </TabsContent>

        <TabsContent value="chunks">
          <KbChunkInspectorTab
            activeIndexVersion={kb.active_index_version}
            canEdit={studio.canEdit}
            patchingChunkId={studio.patchingChunkId}
            onPatchChunk={studio.handlePatchChunk}
            documents={studio.documents}
            inspectDocId={studio.inspectDocId}
            onSelectDocId={(docId) => {
              studio.setInspectDocId(docId);
              studio.setChunkPage(1);
            }}
            chunkSearch={studio.chunkSearch}
            onChunkSearchChange={(val) => {
              studio.setChunkSearch(val);
              studio.setChunkPage(1);
            }}
            chunkRoleFilter={studio.chunkRoleFilter}
            onChunkRoleFilterChange={(role) => {
              studio.setChunkRoleFilter(role);
              studio.setChunkPage(1);
            }}
            loadingChunks={studio.loadingChunks}
            chunks={studio.chunks}
            copiedChunkId={studio.copiedChunkId}
            onCopyChunk={async (chunkId, content) => {
              try {
                await navigator.clipboard.writeText(content);
                studio.setCopiedChunkId(chunkId);
                setTimeout(() => studio.setCopiedChunkId(null), 1500);
              } catch {}
            }}
            chunkPage={studio.chunkPage}
            totalChunkPages={studio.totalChunkPages}
            chunkTotal={studio.chunkTotal}
            onPageChange={studio.setChunkPage}
            testRetrievalQuery={studio.testRetrievalQuery}
            onTestRetrievalQueryChange={studio.setTestRetrievalQuery}
            testRetrievalBusy={studio.testRetrievalBusy}
            testRetrievalResults={studio.testRetrievalResults}
            testRetrievalMeta={studio.testRetrievalMeta}
            testRetrievalError={studio.testRetrievalError}
            onRunTestRetrieval={studio.handleRunTestRetrieval}
            onClearTestRetrieval={() => {
              studio.setTestRetrievalResults(null);
              studio.setTestRetrievalMeta(null);
              studio.setTestRetrievalError(null);
            }}
          />
        </TabsContent>

        <TabsContent value="prompt" className="space-y-4">
          <KbInheritanceBar
            section="prompt"
            sectionLabel="Prompt & Persona"
            mode={studio.configInheritance.prompt}
            hasWorkspaceDefault={Boolean(wsDefaults.prompt)}
            canEdit={studio.canEdit}
            saving={studio.savingSettings}
            onToggleMode={studio.handleToggleSectionInheritance}
          />
          <PromptPersonaTab
            kbName={kb.name}
            workspaceName={studio.activeWorkspace?.name}
            canEdit={studio.canEdit}
            systemPrompt={studio.systemPrompt}
            onSystemPromptChange={studio.setSystemPrompt}
            promptConfig={studio.promptConfig}
            onPromptConfigChange={studio.setPromptConfig}
            guardrailConfig={studio.guardrailConfig}
            contextWindowTokens={activeLlmConn?.context_window_tokens ?? null}
            saving={studio.savingSettings}
            feedback={studio.settingsFeedback}
            onSave={studio.handleSavePromptAndPersona}
            onSaveAndTest={studio.handleSaveAndTestInPlayground}
          />
        </TabsContent>

        <TabsContent value="guardrails" className="space-y-4">
          <KbInheritanceBar
            section="guardrails"
            sectionLabel="Guardrails & Safety"
            mode={studio.configInheritance.guardrails}
            hasWorkspaceDefault={Boolean(wsDefaults.guardrails)}
            canEdit={studio.canEdit}
            saving={studio.savingSettings}
            onToggleMode={studio.handleToggleSectionInheritance}
          />
          <GuardrailsSafetyTab
            canEdit={studio.canEdit}
            guardrailConfig={studio.guardrailConfig}
            onGuardrailConfigChange={studio.setGuardrailConfig}
            nliEnabled={studio.nliEnabled}
            onNliEnabledChange={studio.setNliEnabled}
            saving={studio.savingSettings}
            feedback={studio.settingsFeedback}
            onSave={studio.handleSaveGuardrails}
          />
        </TabsContent>

        <TabsContent value="retrieval" className="space-y-4">
          <KbInheritanceBar
            section="retrieval"
            sectionLabel="Retrieval"
            mode={studio.configInheritance.retrieval}
            hasWorkspaceDefault={Boolean(wsDefaults.retrieval)}
            canEdit={studio.canEdit}
            saving={studio.savingSettings}
            onToggleMode={studio.handleToggleSectionInheritance}
          />
          <KbInheritanceBar
            section="llm"
            sectionLabel="LLM Connections"
            mode={studio.configInheritance.llm}
            hasWorkspaceDefault={Boolean(wsDefaults.llm)}
            canEdit={studio.canEdit}
            saving={studio.savingSettings}
            onToggleMode={studio.handleToggleSectionInheritance}
          />
          <KbRetrievalLlmTab
            canEdit={studio.canEdit}
            editName={studio.editName}
            onEditNameChange={studio.setEditName}
            editDesc={studio.editDesc}
            onEditDescChange={studio.setEditDesc}
            topK={studio.topK}
            onTopKChange={studio.setTopK}
            vectorWeight={studio.vectorWeight}
            onVectorWeightChange={studio.setVectorWeight}
            ftsWeight={studio.ftsWeight}
            onFtsWeightChange={studio.setFtsWeight}
            rrfK={studio.rrfK}
            onRrfKChange={studio.setRrfK}
            minSimilarity={studio.minSimilarity}
            onMinSimilarityChange={studio.setMinSimilarity}
            reranker={studio.reranker}
            onRerankerChange={studio.setReranker}
            nliEnabled={studio.nliEnabled}
            onNliEnabledChange={studio.setNliEnabled}
            queryRewriteConfig={studio.queryRewriteConfig}
            onQueryRewriteConfigChange={studio.setQueryRewriteConfig}
            semanticCacheConfig={studio.semanticCacheConfig}
            onSemanticCacheConfigChange={studio.setSemanticCacheConfig}
            neighborWindow={studio.neighborWindow}
            onNeighborWindowChange={studio.setNeighborWindow}
            mmrEnabled={studio.mmrEnabled}
            onMmrEnabledChange={studio.setMmrEnabled}
            mmrLambda={studio.mmrLambda}
            onMmrLambdaChange={studio.setMmrLambda}
            excludeExpiredDocuments={studio.excludeExpiredDocuments}
            onExcludeExpiredDocumentsChange={studio.setExcludeExpiredDocuments}
            defaultFilterMode={studio.defaultFilterMode}
            onDefaultFilterModeChange={studio.setDefaultFilterMode}
            defaultFilterPairs={studio.defaultFilterPairs}
            onDefaultFilterPairsChange={studio.setDefaultFilterPairs}
            defaultFilterJson={studio.defaultFilterJson}
            onDefaultFilterJsonChange={studio.setDefaultFilterJson}
            lexicalQueryMode={studio.lexicalQueryMode}
            onLexicalQueryModeChange={studio.setLexicalQueryMode}
            exactMatchConfig={studio.exactMatchConfig}
            onExactMatchConfigChange={studio.setExactMatchConfig}
            companionGraphConfig={studio.companionGraphConfig}
            onCompanionGraphConfigChange={studio.setCompanionGraphConfig}
            companionEdgesJson={studio.companionEdgesJson}
            onCompanionEdgesJsonChange={studio.setCompanionEdgesJson}
            chatConnections={studio.chatConnections}
            workspaceDefaultLlmId={wsDefaults.llm?.default_llm_connection_id || null}
            defaultLlmId={studio.defaultLlmId}
            onDefaultLlmIdChange={studio.setDefaultLlmId}
            fallbackLlmId={studio.fallbackLlmId}
            onFallbackLlmIdChange={studio.setFallbackLlmId}
            temperature={studio.temperature}
            onTemperatureChange={studio.setTemperature}
            maxOutputTokens={studio.maxOutputTokens}
            onMaxOutputTokensChange={studio.setMaxOutputTokens}
            topP={studio.topP}
            onTopPChange={studio.setTopP}
            memoryEnabled={studio.memoryEnabled}
            onMemoryEnabledChange={studio.setMemoryEnabled}
            memoryMaxTurns={studio.memoryMaxTurns}
            onMemoryMaxTurnsChange={studio.setMemoryMaxTurns}
            savingSettings={studio.savingSettings}
            settingsFeedback={studio.settingsFeedback}
            onSaveSettings={studio.handleSaveRetrievalAndLlm}
          />
        </TabsContent>

        <TabsContent value="indexing" className="space-y-4">
          <KbInheritanceBar
            section="processing"
            sectionLabel="Indexing & Processing"
            mode={studio.configInheritance.processing}
            hasWorkspaceDefault={Boolean(wsDefaults.processing)}
            canEdit={studio.canEdit}
            saving={studio.savingSettings}
            onToggleMode={studio.handleToggleSectionInheritance}
          />
          <KbIndexingTab
            kb={kb}
            activeWorkspaceId={studio.activeWorkspaceId}
            canEdit={studio.canEdit}
            canAdmin={studio.canAdmin}
            isReindexing={isReindexing}
            modelMaxTokens={modelMaxTokens}
            chunkStrategy={studio.chunkStrategy}
            onChunkStrategyChange={studio.setChunkStrategy}
            chunkSize={studio.chunkSize}
            onChunkSizeChange={studio.setChunkSize}
            chunkOverlap={studio.chunkOverlap}
            onChunkOverlapChange={studio.setChunkOverlap}
            chunkingConfig={studio.chunkingConfig}
            onChunkingConfigChange={studio.setChunkingConfig}
            chatConnections={studio.chatConnections}
            savingSettings={studio.savingSettings}
            settingsFeedback={studio.settingsFeedback}
            processingConfig={studio.processingConfig}
            onProcessingConfigChange={studio.setProcessingConfig}
            savingProcessing={studio.savingProcessing}
            processingFeedback={studio.processingFeedback}
            platformGuardrailLimits={studio.platformGuardrailLimits}
            onOpenReindex={() => {
              studio.setReindexError(null);
              studio.setIsReindexOpen(true);
              if (studio.embeddingModels.length === 0) {
                void studio.loadEmbeddingCatalog();
              }
            }}
            onSaveSettings={studio.handleSaveChunking}
            onSaveProcessingConfig={studio.handleSaveProcessingConfig}
            onIngestionGuardrailsUpdated={(updatedKb, updatedWarnings) => {
              studio.setKb(updatedKb);
              studio.setKbWarnings(updatedWarnings);
            }}
          />
        </TabsContent>

        <TabsContent value="eval">
          <KbEvalStudioTab
            kb={kb}
            documents={studio.documents}
            chatConnections={studio.chatConnections}
            canEdit={studio.canEdit}
          />
        </TabsContent>
      </Tabs>

      <KbStudioDialogs
        kb={kb}
        activeWorkspaceId={studio.activeWorkspaceId}
        documentCount={studio.documents.length}
        previewDoc={studio.previewDoc}
        onClosePreview={() => studio.setPreviewDoc(null)}
        deletingDoc={studio.deletingDoc}
        deletingDocBusy={studio.deletingDocBusy}
        onCloseDeleteDoc={() => studio.setDeletingDoc(null)}
        onConfirmDeleteDoc={studio.handleDeleteDocument}
        isReindexOpen={studio.isReindexOpen}
        onReindexOpenChange={studio.setIsReindexOpen}
        embeddingModels={studio.embeddingModels}
        loadingModels={studio.loadingModels}
        reindexModelId={studio.reindexModelId}
        reindexDim={studio.reindexDim}
        reindexConnId={studio.reindexConnId}
        onSelectReindexModel={({ modelId, dim, connectionId }) => {
          studio.setReindexModelId(modelId);
          studio.setReindexDim(dim);
          studio.setReindexConnId(connectionId);
        }}
        reindexStrategy={studio.reindexStrategy}
        onReindexStrategyChange={studio.setReindexStrategy}
        reindexChunkSize={studio.reindexChunkSize}
        onReindexChunkSizeChange={studio.setReindexChunkSize}
        reindexChunkOverlap={studio.reindexChunkOverlap}
        onReindexChunkOverlapChange={studio.setReindexChunkOverlap}
        reindexReparseMode={studio.reindexReparseMode}
        onReindexReparseModeChange={studio.setReindexReparseMode}
        reindexingBusy={studio.reindexingBusy}
        reindexError={studio.reindexError}
        onConfirmReindex={studio.handleTriggerReindex}
        isDeleteKbOpen={studio.isDeleteKbOpen}
        onDeleteKbOpenChange={studio.setIsDeleteKbOpen}
        deleteKbConfirm={studio.deleteKbConfirm}
        onDeleteKbConfirmChange={studio.setDeleteKbConfirm}
        deletingKb={studio.deletingKb}
        onConfirmDeleteKb={studio.handleDeleteKb}
      />

      <DocumentMetadataDialog
        doc={studio.editingMetaDoc}
        saving={studio.savingDocMeta}
        onClose={() => studio.setEditingMetaDoc(null)}
        onSave={studio.handleUpdateDocumentMetadata}
      />
    </PageShell>
  );
}

export default function KnowledgeBaseDetailPage() {
  return (
    <Suspense
      fallback={
        <PageShell width="wide">
          <div className="flex items-center justify-center gap-2 py-20 text-muted-foreground">
            <Loader2 className="size-4 animate-spin text-primary" aria-hidden="true" />
            <span className="text-sm">Loading Knowledge Base Studio…</span>
          </div>
        </PageShell>
      }
    >
      <KnowledgeBaseDetailContent />
    </Suspense>
  );
}
