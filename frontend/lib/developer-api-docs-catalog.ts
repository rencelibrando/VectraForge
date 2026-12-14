import type { ApiEndpointDoc } from "./developer-api-docs";

export const API_ENDPOINT_DOCS: ReadonlyArray<ApiEndpointDoc> = [
  {
    id: "v1-kb-retrieve",
    domain: "rag",
    title: "Single-KB Hybrid Retrieval",
    method: "POST",
    path: "/v1/kbs/:kbId/retrieve",
    scope: "retrieve",
    kbRestrictedNote: "Requires kbId to be listed in allowed_kb_ids (if restricted).",
    description:
      "Execute hybrid pgvector + PostgreSQL full-text search (RRF) with optional reranking, metadata DSL filtering, and ACL group isolation without invoking an LLM.",
    params: [
      { name: "kbId", location: "path", type: "uuid", required: true, description: "Target Knowledge Base ID." },
      { name: "query", location: "body", type: "string", required: true, description: "Natural-language search query." },
      { name: "top_k", location: "body", type: "number", required: false, description: "Max chunks to return (overrides KB default)." },
      { name: "min_similarity", location: "body", type: "number", required: false, description: "Minimum cosine similarity threshold (0-1)." },
      { name: "vector_weight / fts_weight", location: "body", type: "number", required: false, description: "Override hybrid RRF vector vs. keyword weights (0-5)." },
      { name: "rrf_k", location: "body", type: "number", required: false, description: "Reciprocal Rank Fusion constant (default 60)." },
      { name: "lexical_query_mode", location: "body", type: "string", required: false, description: "websearch | auto | relaxed_or (FTS query mode)." },
      { name: "reranker", location: "body", type: "string", required: false, description: "none | cohere | jina | cross-encoder." },
      { name: "metadata_filter", location: "body", type: "object", required: false, description: "Metadata filter DSL expression." },
      { name: "profiles", location: "body", type: "string[]", required: false, description: "Optional Content Profile slugs or UUIDs to restrict/tune multi-profile lanes inside this KB." },
      { name: "acl_groups", location: "body", type: "string[]", required: false, description: "Caller ACL groups enforced against document ACLs." },
      { name: "bypass_cache", location: "body", type: "boolean", required: false, description: "Skip semantic cache lookup." },
    ],
    requestExample: `{
  "query": "What is our parental leave policy?",
  "top_k": 5,
  "min_similarity": 0.25,
  "metadata_filter": { "department": "HR" },
  "acl_groups": ["employees"]
}`,
    responseStatus: 200,
    responseExample: `{
  "kb_id": "2c8b0f26-...",
  "index_version": 1,
  "query": "What is our parental leave policy?",
  "abstained": false,
  "chunks": [
    {
      "chunk_id": "9f1a...",
      "document_id": "a13b...",
      "filename": "employee_handbook.pdf",
      "chunk_index": 4,
      "content": "Full-time employees receive 16 weeks of paid parental leave...",
      "vector_similarity": 0.84,
      "fts_rank": 0.62,
      "rrf_score": 0.031
    }
  ],
  "citations": [
    { "chunk_id": "9f1a...", "filename": "employee_handbook.pdf", "page_number": 12, "similarity": 0.84 }
  ],
  "latency_ms": 42
}`,
  },
  {
    id: "v1-federated-retrieve",
    domain: "rag",
    title: "Federated Multi-KB Retrieval",
    method: "POST",
    path: "/v1/retrieve",
    scope: "retrieve",
    kbRestrictedNote: "Every ID in kb_ids must be permitted by allowed_kb_ids.",
    description:
      "Retrieve across one or multiple Knowledge Bases in a single call using kb_id or kb_ids[].",
    params: [
      { name: "query", location: "body", type: "string", required: true, description: "Search query text." },
      { name: "kb_id / kb_ids", location: "body", type: "uuid | uuid[]", required: true, description: "Single KB UUID or array of KB UUIDs." },
      { name: "top_k", location: "body", type: "number", required: false, description: "Final merged chunk limit." },
      { name: "min_similarity", location: "body", type: "number", required: false, description: "Minimum cosine similarity threshold (single-KB mode)." },
      { name: "reranker", location: "body", type: "string", required: false, description: "none | cohere | jina | cross-encoder (single-KB mode)." },
      { name: "metadata_filter", location: "body", type: "object", required: false, description: "Metadata filter DSL." },
      { name: "acl_groups", location: "body", type: "string[]", required: false, description: "ACL groups filter." },
      { name: "bypass_cache", location: "body", type: "boolean", required: false, description: "Skip semantic cache lookup." },
    ],
    requestExample: `{
  "kb_ids": ["2c8b0f26-...", "7d41c90a-..."],
  "query": "Incident escalation SLA for enterprise accounts",
  "top_k": 8
}`,
    responseStatus: 200,
    responseExample: `{
  "queried_kb_ids": ["2c8b0f26-...", "7d41c90a-..."],
  "chunks": [],
  "citations": [],
  "latency_ms": 68
}`,
  },
  {
    id: "v1-kb-chat",
    domain: "rag",
    title: "Single-KB RAG Chat (SSE or JSON)",
    method: "POST",
    path: "/v1/kbs/:kbId/chat",
    scope: "chat",
    kbRestrictedNote: "Requires kbId to be listed in allowed_kb_ids (if restricted).",
    description:
      "Run the full composable RAG pipeline (guardrails, PII redaction, hybrid search, rerank, prompt assembly, LLM streaming with failover, optional NLI grounding). Streams SSE by default or returns JSON when stream: false.",
    params: [
      { name: "kbId", location: "path", type: "uuid", required: true, description: "Target Knowledge Base ID." },
      { name: "query", location: "body", type: "string", required: true, description: "User question." },
      { name: "stream", location: "body", type: "boolean", required: false, description: "Default true (SSE). Set false for single JSON response." },
      { name: "include_citations", location: "body", type: "boolean", required: false, description: "Default true. Include source citations." },
      { name: "session_id", location: "body", type: "uuid", required: false, description: "Optional UUID for persistent multi-turn conversation memory." },
      { name: "llm_connection_id", location: "body", type: "uuid", required: false, description: "Optional workspace chat LLM connection override." },
      { name: "history", location: "body", type: "Array<{role,content}>", required: false, description: "Optional inline conversation turns." },
      { name: "metadata_filter", location: "body", type: "object", required: false, description: "Metadata filter DSL." },
      { name: "profiles", location: "body", type: "string[]", required: false, description: "Optional Content Profile slugs or UUIDs for multi-profile retrieval inside this KB." },
      { name: "acl_groups", location: "body", type: "string[]", required: false, description: "Caller ACL groups." },
      { name: "bypass_cache", location: "body", type: "boolean", required: false, description: "Skip semantic cache lookup." },
    ],
    requestExample: `{
  "query": "Summarize our remote work reimbursement policy.",
  "stream": false,
  "include_citations": true,
  "metadata_filter": { "department": "HR" }
}`,
    responseStatus: 200,
    responseExample: `{
  "answer": "Employees may expense up to $500 annually for home office equipment [1].",
  "citations": [
    { "chunk_id": "9f1a...", "filename": "employee_handbook.pdf", "page_number": 8, "similarity": 0.87 }
  ],
  "rag_analytics": {
    "latency_ms": 812,
    "input_tokens": 1240,
    "output_tokens": 94,
    "grounding_score": 96.0
  }
}`,
  },
  {
    id: "v1-federated-chat",
    domain: "rag",
    title: "Federated Multi-KB Chat",
    method: "POST",
    path: "/v1/chat",
    scope: "chat",
    kbRestrictedNote: "Every ID in kb_ids must be permitted by allowed_kb_ids.",
    description:
      "Execute end-to-end RAG chat across multiple Knowledge Bases using kb_id or kb_ids[], supporting both SSE streaming and JSON mode.",
    params: [
      { name: "query", location: "body", type: "string", required: true, description: "User question." },
      { name: "kb_id / kb_ids", location: "body", type: "uuid | uuid[]", required: true, description: "Target KB UUID or array of KB UUIDs." },
      { name: "stream", location: "body", type: "boolean", required: false, description: "Default true (SSE); false for JSON." },
      { name: "include_citations", location: "body", type: "boolean", required: false, description: "Default true. Include source citations." },
      { name: "session_id", location: "body", type: "uuid", required: false, description: "Optional multi-turn session UUID." },
      { name: "llm_connection_id", location: "body", type: "uuid", required: false, description: "Optional workspace chat LLM connection override." },
      { name: "history", location: "body", type: "Array<{role,content}>", required: false, description: "Optional inline conversation turns." },
      { name: "metadata_filter", location: "body", type: "object", required: false, description: "Metadata filter DSL." },
      { name: "profiles", location: "body", type: "string[]", required: false, description: "Optional Content Profile slugs or UUIDs scoped across the requested Knowledge Bases." },
      { name: "acl_groups", location: "body", type: "string[]", required: false, description: "Caller ACL groups." },
    ],
    requestExample: `{
  "kb_ids": ["2c8b0f26-...", "7d41c90a-..."],
  "query": "Compare our SOC2 retention window and HR onboarding records policy.",
  "stream": false
}`,
    responseStatus: 200,
    responseExample: `{
  "answer": "SOC2 audit logs are retained for 365 days while HR onboarding records...",
  "citations": [],
  "rag_analytics": { "latency_ms": 945, "queried_kb_ids": ["2c8b0f26-...", "7d41c90a-..."] }
}`,
  },
  {
    id: "v1-kbs-list",
    domain: "knowledge_bases",
    title: "List Knowledge Bases",
    method: "GET",
    path: "/v1/kbs",
    scope: "kbs:read",
    kbRestrictedNote: "Automatically filtered to allowed_kb_ids when key is KB-restricted.",
    description:
      "List Knowledge Bases in the workspace along with embedding model info, active_index_version, status, document counts, and chunk counts.",
    params: [],
    responseStatus: 200,
    responseExample: `{
  "knowledge_bases": [
    {
      "id": "2c8b0f26-...",
      "name": "Company Handbook",
      "embedding_model_id": "intfloat/multilingual-e5-base",
      "embedding_dim": 768,
      "active_index_version": 2,
      "status": "ready",
      "document_count": 14,
      "ready_document_count": 14,
      "chunk_count": 412
    }
  ]
}`,
  },
  {
    id: "v1-kbs-create",
    domain: "knowledge_bases",
    title: "Create Knowledge Base",
    method: "POST",
    path: "/v1/kbs",
    scope: "kbs:write",
    kbRestrictedNote: "Requires an unrestricted key (allowed_kb_ids = null).",
    description:
      "Provision a new Knowledge Base inheriting workspace AI defaults, or override embedding model, chunking strategy, retrieval, prompt, and guardrail settings.",
    params: [
      { name: "name", location: "body", type: "string", required: true, description: "KB display name (2-100 chars)." },
      { name: "description", location: "body", type: "string", required: false, description: "Optional description (max 1000 chars)." },
      { name: "embedding_model_id", location: "body", type: "string", required: false, description: "Enabled embedding model ID from /v1/models/embeddings." },
      { name: "embedding_dim", location: "body", type: "number", required: false, description: "Dimension (384, 512, 768, 1024, 1536, 3072) if Matryoshka/custom." },
      { name: "chunk_size / chunk_overlap", location: "body", type: "number", required: false, description: "Chunking token budget (default 512 / 64)." },
      { name: "chunking_strategy", location: "body", type: "string", required: false, description: "recursive | heading | sentence | parent_child | semantic | ..." },
      { name: "retrieval_config / guardrail_config / prompt_config", location: "body", type: "object", required: false, description: "Declarative pipeline configuration blocks." },
    ],
    requestExample: `{
  "name": "Product Docs 2026",
  "description": "Public API and SDK documentation",
  "chunk_size": 512,
  "chunk_overlap": 64,
  "chunking_strategy": "recursive"
}`,
    responseStatus: 201,
    responseExample: `{
  "knowledge_base": { "id": "8e12...", "name": "Product Docs 2026", "status": "ready" },
  "warnings": []
}`,
  },
  {
    id: "v1-kbs-get",
    domain: "knowledge_bases",
    title: "Get Knowledge Base",
    method: "GET",
    path: "/v1/kbs/:kbId",
    scope: "kbs:read",
    kbRestrictedNote: "Requires kbId to be listed in allowed_kb_ids (if restricted).",
    description: "Fetch full Knowledge Base configuration, live document/chunk counts, and guardrail limits.",
    params: [
      { name: "kbId", location: "path", type: "uuid", required: true, description: "Knowledge Base ID." },
    ],
    responseStatus: 200,
    responseExample: `{
  "knowledge_base": { "id": "2c8b0f26-...", "name": "Company Handbook", "active_index_version": 2 },
  "warnings": []
}`,
  },
  {
    id: "v1-kbs-patch",
    domain: "knowledge_bases",
    title: "Update Knowledge Base Configuration",
    method: "PATCH",
    path: "/v1/kbs/:kbId",
    scope: "kbs:write",
    kbRestrictedNote: "Requires kbId to be listed in allowed_kb_ids (if restricted).",
    description:
      "Update prompt_config, guardrail_config, retrieval_config, generation_config, processing_config, or default LLM connections. Automatically records a KB config version snapshot.",
    params: [
      { name: "kbId", location: "path", type: "uuid", required: true, description: "Knowledge Base ID." },
      { name: "name / description", location: "body", type: "string", required: false, description: "Updated KB display metadata." },
      { name: "system_prompt", location: "body", type: "string", required: false, description: "Updated system prompt template." },
      { name: "retrieval_config / prompt_config / generation_config / guardrail_config / processing_config", location: "body", type: "object", required: false, description: "Partial updates merged onto current KB configuration." },
    ],
    requestExample: `{
  "retrieval_config": { "top_k": 10, "min_similarity": 0.30 },
  "guardrail_config": { "strict_context_only": true }
}`,
    responseStatus: 200,
    responseExample: `{
  "knowledge_base": { "id": "2c8b0f26-...", "retrieval_config": { "top_k": 10, "min_similarity": 0.3 } },
  "warnings": []
}`,
  },
  {
    id: "v1-kbs-reindex",
    domain: "knowledge_bases",
    title: "Trigger Zero-Downtime Re-Index",
    method: "POST",
    path: "/v1/kbs/:kbId/reindex",
    scope: "kbs:write",
    kbRestrictedNote: "Requires kbId to be listed in allowed_kb_ids (if restricted).",
    description:
      "Enqueue a zero-downtime re-index job to switch embedding models, update chunking, or re-OCR scanned documents while existing queries keep serving the active index_version.",
    params: [
      { name: "kbId", location: "path", type: "uuid", required: true, description: "Knowledge Base ID." },
      { name: "embedding_model_id", location: "body", type: "string", required: false, description: "New embedding model ID." },
      { name: "chunking_strategy / chunk_size / chunk_overlap", location: "body", type: "string | number", required: false, description: "Updated chunking parameters." },
      { name: "reparse", location: "body", type: "string", required: false, description: "none (default) | ocr_only | all." },
    ],
    requestExample: `{
  "reparse": "ocr_only",
  "chunk_size": 512,
  "chunk_overlap": 64
}`,
    responseStatus: 202,
    responseExample: `{
  "job_id": "5b14...",
  "kb_id": "2c8b0f26-...",
  "target_version": 3,
  "reparse": "ocr_only",
  "status": "reindexing"
}`,
  },
  {
    id: "v1-kbs-delete",
    domain: "knowledge_bases",
    title: "Delete Knowledge Base",
    method: "DELETE",
    path: "/v1/kbs/:kbId",
    scope: "kbs:write",
    kbRestrictedNote: "Requires kbId to be listed in allowed_kb_ids (if restricted).",
    description: "Purge private Storage files, cancel active ingestion jobs, and delete the Knowledge Base.",
    params: [
      { name: "kbId", location: "path", type: "uuid", required: true, description: "Knowledge Base ID." },
    ],
    responseStatus: 200,
    responseExample: `{
  "deleted": true,
  "id": "2c8b0f26-...",
  "deleted_storage_files": 14
}`,
  },
  {
    id: "v1-kb-profiles-list",
    domain: "knowledge_bases",
    title: "List KB Content Profiles",
    method: "GET",
    path: "/v1/kbs/:kbId/profiles",
    scope: "kbs:read",
    kbRestrictedNote: "Requires kbId to be listed in allowed_kb_ids (if restricted).",
    description: "List sub-KB Content Profiles configured inside a Knowledge Base (per-corpus chunking, retrieval, and ingestion PII rules).",
    params: [
      { name: "kbId", location: "path", type: "uuid", required: true, description: "Knowledge Base ID." },
    ],
    responseStatus: 200,
    responseExample: `{
  "kb_id": "2c8b0f26-...",
  "profiles": [
    { "id": "8a1c...", "slug": "statutes", "name": "Statutes", "chunking_strategy": "hierarchical_context", "is_default": true }
  ]
}`,
  },
  {
    id: "v1-kb-profiles-create",
    domain: "knowledge_bases",
    title: "Create KB Content Profile",
    method: "POST",
    path: "/v1/kbs/:kbId/profiles",
    scope: "kbs:write",
    kbRestrictedNote: "Requires kbId to be listed in allowed_kb_ids (if restricted).",
    description: "Create a sub-KB Content Profile inside a Knowledge Base so distinct document types can use tailored chunking, metadata match rules, and retrieval weights within one KB.",
    params: [
      { name: "kbId", location: "path", type: "uuid", required: true, description: "Knowledge Base ID." },
      { name: "slug", location: "body", type: "string", required: true, description: "Lowercase slug identifier (e.g. statutes, jurisprudence)." },
      { name: "name", location: "body", type: "string", required: true, description: "Human-readable profile name." },
      { name: "chunking_strategy", location: "body", type: "string", required: false, description: "Optional chunking strategy override." },
      { name: "retrieval_config", location: "body", type: "object", required: false, description: "Partial retrieval overrides (top_k, fts_weight, min_similarity, exact_match, companion_graph, neighbor_window)." },
      { name: "metadata_match", location: "body", type: "object", required: false, description: "Automatic upload metadata match rules (e.g. { \"source_type\": \"article\" })." },
    ],
    requestExample: `{
  "slug": "statutes",
  "name": "Statutes (RA 386 & EO 209)",
  "chunking_strategy": "hierarchical_context",
  "chunk_size": 512,
  "chunk_overlap": 64,
  "metadata_match": { "source_type": "article" }
}`,
    responseStatus: 201,
    responseExample: `{
  "profile": {
    "id": "8a1c...",
    "kb_id": "2c8b0f26-...",
    "slug": "statutes",
    "name": "Statutes (RA 386 & EO 209)"
  }
}`,
  },
  {
    id: "v1-kb-profiles-update",
    domain: "knowledge_bases",
    title: "Update KB Content Profile",
    method: "PATCH",
    path: "/v1/kbs/:kbId/profiles/:profileId",
    scope: "kbs:write",
    kbRestrictedNote: "Requires kbId to be listed in allowed_kb_ids (if restricted).",
    description: "Update chunking, retrieval, metadata auto-matching, or ingestion PII overrides on an existing Content Profile.",
    params: [
      { name: "kbId", location: "path", type: "uuid", required: true, description: "Knowledge Base ID." },
      { name: "profileId", location: "path", type: "uuid", required: true, description: "Content Profile UUID." },
      { name: "retrieval_config", location: "body", type: "object", required: false, description: "Partial retrieval parameter overrides." },
    ],
    requestExample: `{
  "retrieval_config": { "fts_weight": 2.0, "min_similarity": 0.0 }
}`,
    responseStatus: 200,
    responseExample: `{
  "profile": { "id": "8a1c...", "slug": "statutes", "updated_at": "2026-12-15T00:00:00Z" }
}`,
  },
  {
    id: "v1-kb-profiles-delete",
    domain: "knowledge_bases",
    title: "Delete KB Content Profile",
    method: "DELETE",
    path: "/v1/kbs/:kbId/profiles/:profileId",
    scope: "kbs:write",
    kbRestrictedNote: "Requires kbId to be listed in allowed_kb_ids (if restricted).",
    description: "Delete a Content Profile (linked documents remain in the KB with profile_id cleared).",
    params: [
      { name: "kbId", location: "path", type: "uuid", required: true, description: "Knowledge Base ID." },
      { name: "profileId", location: "path", type: "uuid", required: true, description: "Content Profile UUID." },
    ],
    responseStatus: 200,
    responseExample: `{
  "deleted": true,
  "id": "8a1c..."
}`,
  },
  {
    id: "v1-docs-list",
    domain: "documents",
    title: "List KB Documents",
    method: "GET",
    path: "/v1/kbs/:kbId/documents",
    scope: "documents:read",
    description: "List documents in a Knowledge Base with status, progress, chunk counts, and freshness metadata.",
    params: [
      { name: "kbId", location: "path", type: "uuid", required: true, description: "Knowledge Base ID." },
      { name: "status", location: "query", type: "string", required: false, description: "queued | extracting | chunking | embedding | ready | error." },
      { name: "search", location: "query", type: "string", required: false, description: "Case-insensitive filename search." },
      { name: "limit / offset", location: "query", type: "number", required: false, description: "Pagination bounds (default 100, max 200)." },
    ],
    responseStatus: 200,
    responseExample: `{
  "kb_id": "2c8b0f26-...",
  "documents": [
    { "id": "a13b...", "filename": "employee_handbook.pdf", "status": "ready", "chunk_count": 48 }
  ]
}`,
  },
  {
    id: "v1-docs-upload",
    domain: "documents",
    title: "Upload Document(s)",
    method: "POST",
    path: "/v1/kbs/:kbId/documents",
    scope: "documents:write",
    description:
      "Upload one or more files (.pdf, .docx, .txt, .md, .csv, .xlsx, .pptx, .html, .json, .png, .jpg, .jpeg; max 50 MB each) into private Storage with SHA-256 deduplication and async ingestion queueing.",
    params: [
      { name: "kbId", location: "path", type: "uuid", required: true, description: "Knowledge Base ID." },
      { name: "replace", location: "query", type: "boolean", required: false, description: "Overwrite active duplicate with matching SHA-256." },
      { name: "file / files", location: "multipart", type: "binary", required: true, description: "Document file(s) to upload." },
      { name: "metadata", location: "multipart", type: "JSON string", required: false, description: "Custom metadata tags and optional allowed_groups." },
      { name: "profile_slug / profile_id", location: "multipart", type: "string", required: false, description: "Explicit Content Profile slug or UUID (optional; auto-matched from metadata if omitted)." },
    ],
    responseStatus: 202,
    responseExample: `{
  "deduplicated": false,
  "document_id": "a13b...",
  "job_id": "4e91...",
  "kb_id": "2c8b0f26-...",
  "filename": "employee_handbook.pdf",
  "status": "queued",
  "progress": 0
}`,
  },
  {
    id: "v1-docs-get",
    domain: "documents",
    title: "Get Document Status & Warnings",
    method: "GET",
    path: "/v1/kbs/:kbId/documents/:documentId",
    scope: "documents:read",
    description: "Poll document ingestion progress, chunk/token counts, OCR metrics, and truncation/quality warnings.",
    params: [
      { name: "kbId", location: "path", type: "uuid", required: true, description: "Knowledge Base ID." },
      { name: "documentId", location: "path", type: "uuid", required: true, description: "Document ID." },
    ],
    responseStatus: 200,
    responseExample: `{
  "document_id": "a13b...",
  "status": "ready",
  "progress": 100,
  "chunk_count": 48,
  "token_count": 14220,
  "warnings": []
}`,
  },
  {
    id: "v1-docs-chunks",
    domain: "documents",
    title: "Inspect Document Chunks",
    method: "GET",
    path: "/v1/kbs/:kbId/documents/:documentId/chunks",
    scope: "documents:read",
    description: "Paginate indexed chunks for a document, including chunk_role (standard/parent/child), metadata, and disabled state.",
    params: [
      { name: "kbId", location: "path", type: "uuid", required: true, description: "Knowledge Base ID." },
      { name: "documentId", location: "path", type: "uuid", required: true, description: "Document ID." },
      { name: "page / limit", location: "query", type: "number", required: false, description: "Page number (1-indexed) and page size (max 100)." },
      { name: "search", location: "query", type: "string", required: false, description: "Filter chunks matching substring." },
      { name: "chunk_role", location: "query", type: "string", required: false, description: "standard | parent | child." },
    ],
    responseStatus: 200,
    responseExample: `{
  "active_index_version": 2,
  "page": 1,
  "limit": 25,
  "total": 48,
  "chunks": [
    { "chunk_id": "9f1a...", "chunk_index": 0, "token_count": 312, "content": "..." }
  ]
}`,
  },
  {
    id: "v1-docs-metadata",
    domain: "documents",
    title: "Patch Document Metadata & Lifecycle",
    method: "PATCH",
    path: "/v1/kbs/:kbId/documents/:documentId/metadata",
    scope: "documents:write",
    description: "Zero-re-embedding update for document metadata tags, effective_date, expires_at, and lifecycle_status (active/archived).",
    params: [
      { name: "kbId", location: "path", type: "uuid", required: true, description: "Knowledge Base ID." },
      { name: "documentId", location: "path", type: "uuid", required: true, description: "Document ID." },
      { name: "tags", location: "body", type: "object", required: false, description: "Metadata tags propagated to all active chunks." },
      { name: "effective_date / expires_at", location: "body", type: "ISO-8601 | null", required: false, description: "Freshness validity timestamps." },
      { name: "lifecycle_status", location: "body", type: "string", required: false, description: "active | archived." },
    ],
    requestExample: `{
  "tags": { "department": "HR", "allowed_groups": ["employees"] },
  "expires_at": "2027-12-31T00:00:00Z"
}`,
    responseStatus: 200,
    responseExample: `{
  "document_id": "a13b...",
  "lifecycle_status": "active",
  "updated_chunks": 48
}`,
  },
  {
    id: "v1-docs-bulk",
    domain: "documents",
    title: "Bulk Document Actions",
    method: "POST",
    path: "/v1/kbs/:kbId/documents/bulk",
    scope: "documents:write",
    description: "Apply retry, delete, archive, activate, or tag across up to 100 document IDs in a single request.",
    params: [
      { name: "kbId", location: "path", type: "uuid", required: true, description: "Knowledge Base ID." },
      { name: "document_ids", location: "body", type: "uuid[]", required: true, description: "Target document UUIDs (max 100)." },
      { name: "action", location: "body", type: "string", required: true, description: "retry | delete | archive | activate | tag." },
      { name: "tags", location: "body", type: "object", required: false, description: "Required when action is tag." },
    ],
    requestExample: `{
  "document_ids": ["a13b...", "c44d..."],
  "action": "tag",
  "tags": { "reviewed": true }
}`,
    responseStatus: 200,
    responseExample: `{
  "action": "tag",
  "affected_count": 2,
  "document_ids": ["a13b...", "c44d..."]
}`,
  },
  {
    id: "v1-docs-delete",
    domain: "documents",
    title: "Delete Document",
    method: "DELETE",
    path: "/v1/kbs/:kbId/documents/:documentId",
    scope: "documents:write",
    description: "Delete private Storage files, cancel active ingestion jobs, purge chunks, and remove the document row.",
    params: [
      { name: "kbId", location: "path", type: "uuid", required: true, description: "Knowledge Base ID." },
      { name: "documentId", location: "path", type: "uuid", required: true, description: "Document ID." },
    ],
    responseStatus: 200,
    responseExample: `{
  "deleted": true,
  "id": "a13b..."
}`,
  },
  {
    id: "v1-usage",
    domain: "metrics",
    title: "Calling Key Self-Introspection & 30d Usage",
    method: "GET",
    path: "/v1/usage",
    scope: "any active key",
    description:
      "Inspect the calling API key's identity, scopes, allowed_kb_ids, rate_limit_rpm, and 30-day request, error, token, and latency breakdown.",
    params: [],
    responseStatus: 200,
    responseExample: `{
  "api_key": {
    "id": "77a1...",
    "name": "Production Support Bot",
    "key_prefix": "rag_sk_live_8f3a12bc",
    "scopes": ["retrieve", "chat", "analytics:read"],
    "rate_limit_rpm": 120
  },
  "usage_30d": {
    "requests": 4820,
    "errors": 12,
    "input_tokens": 1820400,
    "output_tokens": 310200,
    "total_tokens": 2130600,
    "avg_latency_ms": 640
  },
  "breakdown_by_event": [
    { "event_type": "chat_completion", "requests": 3200, "errors": 10, "tokens": 2130600, "avg_latency_ms": 810 },
    { "event_type": "retrieve", "requests": 1620, "errors": 2, "tokens": 0, "avg_latency_ms": 48 }
  ]
}`,
  },
  {
    id: "v1-analytics-overview",
    domain: "metrics",
    title: "Workspace & KB Metrics Overview",
    method: "GET",
    path: "/v1/analytics/overview",
    scope: "analytics:read",
    kbRestrictedNote: "Also aliased as GET /v1/metrics. Filtered to allowed_kb_ids when key is KB-restricted.",
    description:
      "Retrieve workspace-scoped RAG KPIs (p50/p95 latency, cache hit rate, stage latency breakdown, query timeline, tokens by model, ingestion health, top KBs, and grounding distribution).",
    params: [
      { name: "days", location: "query", type: "string", required: false, description: "7 | 30 (default) | all." },
      { name: "kb_id", location: "query", type: "uuid", required: false, description: "Optional KB UUID filter." },
      { name: "source", location: "query", type: "string", required: false, description: "all (default) | playground | api." },
    ],
    responseStatus: 200,
    responseExample: `{
  "days": "30",
  "source": "api",
  "summary": {
    "total_kbs": 3,
    "total_documents": 120,
    "total_chunks": 5410,
    "total_queries": 9140,
    "api_queries": 8410,
    "cache_hit_rate": 24.5,
    "p50_latency_ms": 380,
    "p95_latency_ms": 1290,
    "total_input_tokens": 3102000,
    "total_output_tokens": 512000
  },
  "stage_latency_breakdown": [
    { "stage": "llm_stream", "p50_ms": 310, "p95_ms": 1120, "avg_ms": 420, "sample_count": 5100 }
  ],
  "query_timeline": [],
  "tokens_by_model": [],
  "ingestion_health": { "success_rate_percent": 99.2, "expired_documents": 0 },
  "top_knowledge_bases": [],
  "grounding_distribution": { "scored_count": 0, "avg_score": null, "bands": [] }
}`,
  },
  {
    id: "v1-jobs-summary",
    domain: "ops",
    title: "Pipeline & GPU Queue Summary",
    method: "GET",
    path: "/v1/jobs/summary",
    scope: "ops:read",
    kbRestrictedNote: "Counts are scoped to allowed_kb_ids when key is KB-restricted.",
    description: "Fetch active, queued, running, and 24h failed job counts alongside live local GPU queue saturation.",
    params: [],
    responseStatus: 200,
    responseExample: `{
  "active_count": 2,
  "queued_count": 1,
  "running_count": 1,
  "failed_24h_count": 0,
  "retryable_failed_count": 0,
  "gpu_queue": { "active_queries": 0, "queued_queries": 0, "max_concurrent": 1, "offline": false }
}`,
  },
  {
    id: "v1-jobs-list",
    domain: "ops",
    title: "List Pipeline & Ingestion Jobs",
    method: "GET",
    path: "/v1/jobs",
    scope: "ops:read",
    kbRestrictedNote: "Filtered to allowed_kb_ids when key is KB-restricted.",
    description: "Inspect queued, running, completed, failed, or cancelled document ingestion, re-index, and eval jobs.",
    params: [
      { name: "status", location: "query", type: "string", required: false, description: "queued | running | completed | failed | cancelled | all." },
      { name: "job_type", location: "query", type: "string", required: false, description: "ingest_document | reindex_kb | run_eval | all." },
      { name: "kb_id", location: "query", type: "uuid", required: false, description: "Filter by Knowledge Base UUID." },
      { name: "search", location: "query", type: "string", required: false, description: "Search filename, KB name, eval run, or error message." },
      { name: "limit / offset", location: "query", type: "number", required: false, description: "Pagination bounds (max 100)." },
    ],
    responseStatus: 200,
    responseExample: `{
  "jobs": [
    { "id": "4e91...", "job_type": "ingest_document", "status": "running", "target_name": "handbook.pdf", "attempts": 1 }
  ],
  "total": 1,
  "limit": 25,
  "offset": 0
}`,
  },
  {
    id: "v1-jobs-get",
    domain: "ops",
    title: "Get Pipeline Job",
    method: "GET",
    path: "/v1/jobs/:jobId",
    scope: "ops:read",
    kbRestrictedNote: "Requires job's kb_id to be allowed by allowed_kb_ids.",
    description: "Fetch detailed status, attempt counter, progress, warnings, and last_error for a specific pipeline job.",
    params: [
      { name: "jobId", location: "path", type: "uuid", required: true, description: "Pipeline job UUID." },
    ],
    responseStatus: 200,
    responseExample: `{
  "job": {
    "id": "4e91...",
    "kb_id": "2c8b0f26-...",
    "job_type": "ingest_document",
    "status": "completed",
    "target_name": "handbook.pdf",
    "attempts": 1,
    "max_attempts": 3
  }
}`,
  },
  {
    id: "v1-jobs-cancel",
    domain: "ops",
    title: "Cancel Pipeline Job",
    method: "POST",
    path: "/v1/jobs/:jobId/cancel",
    scope: "ops:write",
    kbRestrictedNote: "Requires job's kb_id to be allowed by allowed_kb_ids.",
    description: "Cooperatively cancel a queued or running ingestion, re-index, or eval job.",
    params: [
      { name: "jobId", location: "path", type: "uuid", required: true, description: "Pipeline job UUID." },
    ],
    responseStatus: 200,
    responseExample: `{
  "job": { "id": "4e91...", "status": "cancelled" }
}`,
  },
  {
    id: "v1-jobs-retry",
    domain: "ops",
    title: "Retry Pipeline Job",
    method: "POST",
    path: "/v1/jobs/:jobId/retry",
    scope: "ops:write",
    kbRestrictedNote: "Requires job's kb_id to be allowed by allowed_kb_ids.",
    description: "Re-enqueue a failed or cancelled document ingestion or KB re-index job.",
    params: [
      { name: "jobId", location: "path", type: "uuid", required: true, description: "Pipeline job UUID." },
    ],
    responseStatus: 200,
    responseExample: `{
  "retried_from_job_id": "4e91...",
  "job": { "id": "9c02...", "status": "queued", "attempts": 0 }
}`,
  },
  {
    id: "v1-cache-summary",
    domain: "ops",
    title: "Get Semantic Cache Summary",
    method: "GET",
    path: "/v1/cache/summary",
    scope: "ops:read",
    kbRestrictedNote: "Filtered to allowed_kb_ids when key is KB-restricted.",
    description: "Inspect active/expired semantic cache entries, hit counts, and last hit timestamps per Knowledge Base.",
    params: [],
    responseStatus: 200,
    responseExample: `{
  "total_active_entries": 42,
  "total_expired_entries": 4,
  "total_hits": 185,
  "kbs": [
    { "kb_id": "2c8b0f26-...", "kb_name": "Company Handbook", "active_entries": 42, "total_hits": 185 }
  ]
}`,
  },
  {
    id: "v1-cache-flush",
    domain: "ops",
    title: "Flush Semantic Cache",
    method: "POST",
    path: "/v1/cache/flush",
    scope: "ops:write",
    kbRestrictedNote: "KB-restricted keys must specify an authorized kb_id.",
    description: "Invalidate cached retrieval and chat responses for a single Knowledge Base or across the workspace.",
    params: [
      { name: "kb_id", location: "body", type: "uuid | null", required: false, description: "Optional KB UUID to scope the flush (required for KB-restricted keys)." },
    ],
    requestExample: `{
  "kb_id": "2c8b0f26-..."
}`,
    responseStatus: 200,
    responseExample: `{
  "deleted_count": 42,
  "kb_id": "2c8b0f26-..."
}`,
  },
  {
    id: "v1-traces-list",
    domain: "ops",
    title: "List Query Traces",
    method: "GET",
    path: "/v1/traces",
    scope: "ops:read",
    kbRestrictedNote: "Filtered to allowed_kb_ids when key is KB-restricted.",
    description: "Query per-request RAG execution traces including stage timings, cache hits, token counts, grounding scores, and abstention/guardrail outcomes.",
    params: [
      { name: "kb_id", location: "query", type: "uuid", required: false, description: "Filter by KB UUID." },
      { name: "source", location: "query", type: "string", required: false, description: "all | playground | api." },
      { name: "event_type", location: "query", type: "string", required: false, description: "all | retrieve | chat_completion." },
      { name: "outcome", location: "query", type: "string", required: false, description: "all | ok | abstained | guardrail_blocked | error." },
      { name: "cache_hit", location: "query", type: "string", required: false, description: "all | true | false." },
      { name: "min_latency_ms / max_grounding", location: "query", type: "number", required: false, description: "Latency floor or grounding ceiling filter." },
      { name: "days", location: "query", type: "number | all", required: false, description: "Lookback window (1-365 or all)." },
      { name: "search", location: "query", type: "string", required: false, description: "Search query/response previews or error codes." },
    ],
    responseStatus: 200,
    responseExample: `{
  "traces": [
    { "id": "3c11...", "event_type": "chat_completion", "source": "api", "latency_ms": 642, "outcome": "ok", "cache_hit": false }
  ],
  "summary": { "total": 124, "cache_hit_rate_pct": 18.5, "p95_latency_ms": 1140 }
}`,
  },
  {
    id: "v1-traces-get",
    domain: "ops",
    title: "Get Query Trace Detail",
    method: "GET",
    path: "/v1/traces/:traceId",
    scope: "ops:read",
    kbRestrictedNote: "Requires all queried KBs in the trace to be allowed by allowed_kb_ids.",
    description: "Fetch full stage_timings_ms breakdown, queried KBs list, grounding score, and previews for a single query trace.",
    params: [
      { name: "traceId", location: "path", type: "uuid", required: true, description: "Query trace UUID." },
    ],
    responseStatus: 200,
    responseExample: `{
  "trace": {
    "id": "3c11...",
    "event_type": "chat_completion",
    "latency_ms": 642,
    "stage_timings_ms": { "embed": 14, "vector_search": 28, "llm_stream": 580 },
    "queried_kbs": [{ "id": "2c8b0f26-...", "name": "Company Handbook" }],
    "outcome": "ok"
  }
}`,
  },
  {
    id: "v1-webhooks-list",
    domain: "webhooks",
    title: "List Outbound Webhooks",
    method: "GET",
    path: "/v1/webhooks",
    scope: "ops:read",
    description: "List workspace outbound webhooks with masked signing secret hints, subscribed events, and last delivery status.",
    params: [],
    responseStatus: 200,
    responseExample: `{
  "webhooks": [
    {
      "id": "9a02...",
      "name": "CI Ingestion Hook",
      "target_url": "https://hooks.example.com/vectraforge",
      "secret_hint": "whsec_****8f2a",
      "subscribed_events": ["document.ready", "document.failed"],
      "is_enabled": true
    }
  ]
}`,
  },
  {
    id: "v1-webhooks-create",
    domain: "webhooks",
    title: "Create Outbound Webhook",
    method: "POST",
    path: "/v1/webhooks",
    scope: "ops:write",
    description:
      "Register a new SSRF-validated outbound webhook endpoint and receive its one-time HMAC-SHA256 signing secret.",
    params: [
      { name: "name", location: "body", type: "string", required: true, description: "Webhook label (1-120 chars)." },
      { name: "target_url", location: "body", type: "string", required: true, description: "Public HTTPS/HTTP URL (SSRF-validated)." },
      { name: "subscribed_events", location: "body", type: "string[]", required: true, description: "document.ready, document.failed, kb.reindexed, eval.completed, eval.regressed, alert.triggered." },
      { name: "is_enabled", location: "body", type: "boolean", required: false, description: "Default true." },
    ],
    requestExample: `{
  "name": "CI Ingestion Hook",
  "target_url": "https://hooks.example.com/vectraforge",
  "subscribed_events": ["document.ready", "document.failed", "kb.reindexed"]
}`,
    responseStatus: 201,
    responseExample: `{
  "webhook": { "id": "9a02...", "name": "CI Ingestion Hook", "secret_hint": "whsec_****8f2a" },
  "signing_secret": "whsec_..."
}`,
  },
  {
    id: "v1-webhooks-patch",
    domain: "webhooks",
    title: "Update Outbound Webhook",
    method: "PATCH",
    path: "/v1/webhooks/:webhookId",
    scope: "ops:write",
    description: "Update webhook name, target_url, subscribed_events, is_enabled, or rotate its signing secret.",
    params: [
      { name: "webhookId", location: "path", type: "uuid", required: true, description: "Webhook UUID." },
      { name: "name / target_url / subscribed_events / is_enabled", location: "body", type: "mixed", required: false, description: "Fields to update." },
      { name: "rotate_secret", location: "body", type: "boolean", required: false, description: "Set true to generate a fresh signing secret." },
    ],
    requestExample: `{
  "is_enabled": true,
  "subscribed_events": ["document.ready", "kb.reindexed"]
}`,
    responseStatus: 200,
    responseExample: `{
  "webhook": { "id": "9a02...", "is_enabled": true }
}`,
  },
  {
    id: "v1-webhooks-delete",
    domain: "webhooks",
    title: "Delete Outbound Webhook",
    method: "DELETE",
    path: "/v1/webhooks/:webhookId",
    scope: "ops:write",
    description: "Delete a workspace webhook and its delivery log history.",
    params: [
      { name: "webhookId", location: "path", type: "uuid", required: true, description: "Webhook UUID." },
    ],
    responseStatus: 200,
    responseExample: `{
  "deleted": true,
  "id": "9a02..."
}`,
  },
  {
    id: "v1-webhooks-test",
    domain: "webhooks",
    title: "Send Test Webhook Event",
    method: "POST",
    path: "/v1/webhooks/:webhookId/test",
    scope: "ops:write",
    description: "Dispatch a signed webhook.test delivery immediately and return the delivery result.",
    params: [
      { name: "webhookId", location: "path", type: "uuid", required: true, description: "Webhook UUID." },
    ],
    responseStatus: 200,
    responseExample: `{
  "delivery": { "id": "d102...", "status": "delivered", "http_status": 200, "latency_ms": 114 }
}`,
  },
  {
    id: "v1-webhooks-deliveries",
    domain: "webhooks",
    title: "List Webhook Deliveries",
    method: "GET",
    path: "/v1/webhooks/deliveries",
    scope: "ops:read",
    description: "Inspect recent webhook delivery attempts, HTTP status codes, latencies, and errors.",
    params: [
      { name: "webhook_id", location: "query", type: "uuid", required: false, description: "Filter by webhook UUID." },
      { name: "status", location: "query", type: "string", required: false, description: "pending | delivered | failed." },
      { name: "limit / offset", location: "query", type: "number", required: false, description: "Pagination bounds." },
    ],
    responseStatus: 200,
    responseExample: `{
  "deliveries": [
    { "id": "d102...", "event_type": "document.ready", "status": "delivered", "http_status": 200, "latency_ms": 92 }
  ],
  "total": 1
}`,
  },
  {
    id: "v1-webhooks-delivery-retry",
    domain: "webhooks",
    title: "Retry Webhook Delivery",
    method: "POST",
    path: "/v1/webhooks/deliveries/:deliveryId/retry",
    scope: "ops:write",
    description: "Re-send a failed or pending webhook delivery using the stored payload and current signing secret.",
    params: [
      { name: "deliveryId", location: "path", type: "uuid", required: true, description: "Webhook delivery UUID." },
    ],
    responseStatus: 200,
    responseExample: `{
  "delivery": { "id": "d102...", "status": "delivered", "attempt_count": 2 }
}`,
  },
  {
    id: "v1-alerts-list",
    domain: "webhooks",
    title: "List Alert Rules",
    method: "GET",
    path: "/v1/alerts",
    scope: "ops:read",
    description: "List proactive team alert rules across Webhook, Slack, Teams, Discord, and Email channels.",
    params: [],
    responseStatus: 200,
    responseExample: `{
  "rules": [
    {
      "id": "6f21...",
      "name": "Document Failure Slack Alert",
      "rule_type": "document_failed",
      "channel_type": "slack",
      "is_enabled": true,
      "trigger_count": 3
    }
  ]
}`,
  },
  {
    id: "v1-alerts-create",
    domain: "webhooks",
    title: "Create Alert Rule",
    method: "POST",
    path: "/v1/alerts",
    scope: "ops:write",
    description:
      "Create a workspace alert rule targeting Webhook, Slack, Teams, Discord, or Email.",
    params: [
      { name: "name", location: "body", type: "string", required: true, description: "Alert rule name." },
      { name: "rule_type", location: "body", type: "string", required: true, description: "document_failed | document_expiring | eval_regressed | kb_reindexed | rate_limit_spike." },
      { name: "channel_type", location: "body", type: "string", required: true, description: "webhook | slack | teams | discord | email." },
      { name: "webhook_id / channel_target", location: "body", type: "string", required: false, description: "Linked webhook UUID or channel target URL/email." },
      { name: "threshold_config", location: "body", type: "object", required: false, description: "Optional rule threshold settings (e.g. days_before, min_drop_pct)." },
    ],
    requestExample: `{
  "name": "Document Failure Slack Alert",
  "rule_type": "document_failed",
  "channel_type": "slack",
  "channel_target": "https://hooks.slack.com/services/T000/B000/XXXX"
}`,
    responseStatus: 201,
    responseExample: `{
  "rule": { "id": "6f21...", "name": "Document Failure Slack Alert", "is_enabled": true }
}`,
  },
  {
    id: "v1-alerts-patch",
    domain: "webhooks",
    title: "Update Alert Rule",
    method: "PATCH",
    path: "/v1/alerts/:ruleId",
    scope: "ops:write",
    description: "Update an alert rule's name, channel target, threshold_config, or enabled state.",
    params: [
      { name: "ruleId", location: "path", type: "uuid", required: true, description: "Alert rule UUID." },
      { name: "name / threshold_config / is_enabled", location: "body", type: "mixed", required: false, description: "Fields to update." },
    ],
    requestExample: `{
  "is_enabled": false
}`,
    responseStatus: 200,
    responseExample: `{
  "rule": { "id": "6f21...", "is_enabled": false }
}`,
  },
  {
    id: "v1-alerts-delete",
    domain: "webhooks",
    title: "Delete Alert Rule",
    method: "DELETE",
    path: "/v1/alerts/:ruleId",
    scope: "ops:write",
    description: "Delete a workspace alert rule.",
    params: [
      { name: "ruleId", location: "path", type: "uuid", required: true, description: "Alert rule UUID." },
    ],
    responseStatus: 200,
    responseExample: `{
  "deleted": true,
  "id": "6f21..."
}`,
  },
  {
    id: "v1-alerts-test",
    domain: "webhooks",
    title: "Test Alert Rule",
    method: "POST",
    path: "/v1/alerts/:ruleId/test",
    scope: "ops:write",
    description: "Trigger a test notification through the alert rule's configured channel.",
    params: [
      { name: "ruleId", location: "path", type: "uuid", required: true, description: "Alert rule UUID." },
    ],
    responseStatus: 200,
    responseExample: `{
  "ok": true,
  "channel_type": "slack"
}`,
  },
  {
    id: "v1-models-embeddings",
    domain: "models",
    title: "List Available Embedding Models",
    method: "GET",
    path: "/v1/models/embeddings",
    scope: "any active key",
    description:
      "List all enabled local, cloud, and custom embedding models with vector dimensions, Matryoshka support, max_tokens, and workspace readiness status.",
    params: [],
    responseStatus: 200,
    responseExample: `{
  "models": [
    {
      "id": "intfloat/multilingual-e5-base",
      "dimensions": 768,
      "max_tokens": 512,
      "deployment_type": "local",
      "is_ready": true
    }
  ]
}`,
  },
];
