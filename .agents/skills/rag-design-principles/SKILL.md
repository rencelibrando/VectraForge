---
name: rag-design-principles
description: >-
  Standard design principles, architectural patterns, and anti-decay practices
  for VectraForge RAG-as-a-Service code. Use this skill when designing,
  implementing, extending, or reviewing ingestion (parsers, chunkers,
  embedders), retrieval (vector stores, hybrid search, rerankers), generation
  (prompt assembly, LLM providers, streaming, citations), or the gateway layer
  (auth, rate limiting, tenant isolation).
---

# RAG Design Principles (Project Standard)

This is the standard practice for all backend and RAG work in VectraForge. It complements the global `rag-architecture-principles` skill and the locked decisions in the root `AGENTS.md`. Where they overlap, the stricter rule wins.

## 1. Core Design Principles

### Dependency Inversion Principle (DIP) and Program to an Interface
High-level RAG orchestration (the pipeline that retrieves context and calls the LLM) never depends directly on concrete tools such as pgvector, OpenAI, or PyMuPDF. Define abstract interfaces (`VectorStore`, `Embedder`, `DocumentParser`) so concrete implementations are interchangeable plugins.

- Ports live in `service-rag-python/services/ports/`; adapters live in `service-rag-python/services/adapters/`.
- Orchestration code imports ports and contracts only, never `psycopg2`, `pgvector`, provider SDKs, or parser libraries.

### Open/Closed Principle (OCP)
The pipeline is open for extension (a new reranker or chunking strategy) and closed for modification. Adding one must not touch core query-routing or streaming code. Register the new class; do not edit the router.

### Separation of Concerns (SoC)
Keep four planes strictly decoupled:

- **Ingestion:** parsing, chunking, embedding, indexing.
- **Retrieval:** hybrid search, metadata filtering, reranking.
- **Generation:** prompt assembly, LLM streaming, citation verification.
- **Infrastructure / gateway:** auth, rate limiting, tenant isolation.

A module in one plane must not import internals from another; communicate through contracts.

### Single Responsibility Principle (SRP)
Each module has one reason to change. Prompt templates, chunking algorithms, and database connection pools each live in isolated modules, never inside API route handlers.

### 12-Factor App (Config and Backing Services)
Every external dependency (vector DB, LLM endpoint, embedding server, cache) is an attached resource configured through environment variables or tenant config payloads. Nothing is hardcoded. Update the matching `env.example` file whenever you add a variable.

## 2. Architectural Patterns for Easy Feature Integration

| Pattern | How it solves integration | Example |
| :--- | :--- | :--- |
| Ports and Adapters (Hexagonal) | Core RAG domain logic sits in the center; external tools connect through standardized adapters. | Swapping a local GGUF inference server for a cloud LLM API means writing one new adapter class and leaving pipeline logic untouched. |
| Strategy | Interchangeable algorithms sit behind a common interface and are selected at runtime. | Tenants choose `FixedSizeChunker`, `SemanticChunker`, or `RecursiveChunker` per upload request. |
| Factory / Registry | String identifiers in config or API requests map to concrete classes. | `"reranker": "cohere"` or `"reranker": "cross-encoder"` in a JSON payload instantiates the right class. |
| Pipeline / Chain of Responsibility | Retrieval and post-processing are composable discrete stages that pass a standardized `ContextState` forward. | Insert an NLI verification or PII redaction stage between retrieval and generation without breaking existing stages. |
| Event-Driven / Pub-Sub Ingestion | Uploads are decoupled from heavy background work via queues. | Adding an OCR step or webhook notification subscribes to a `document.uploaded` event without slowing the upload API. |

Implementation notes for this repository:

- New parsers, chunkers, rerankers, LLM providers, and pipeline stages are added through their registry or factory. Do not add `if/elif` chains on provider names in routers or streaming loops.
- Ingestion stays event-driven: upload returns quickly, work runs on the bounded ingestion worker backed by the PG `ingestion_jobs` table.

## 3. Key Practices to Prevent Codebase Decay

### Standardize internal data contracts
Define strict internal schemas (Pydantic models or TypeScript interfaces) for `Document` and `RetrievedChunk` at module boundaries. New features only need to produce or consume these standard objects.

- Python: `service-rag-python/schemas/contracts.py` (Pydantic v2).
- Frontend: `frontend/types/rag-contracts.ts`.
- Changing a contract requires updating both sides and the tests that cover it in the same change.

### Contract testing for adapters
Write one shared test suite against each abstract interface (for example `BaseVectorStore`). Every time a new database or parser adapter is integrated, run the same contract suite against it to guarantee compatibility.

- Suites live in `service-rag-python/tests/contracts/`.
- A new adapter is not done until it is added to the parametrization of the relevant contract suite and passes.

### Feature flags and pipeline configs
Drive pipeline behavior through declarative configuration (YAML or JSON per tenant or workspace) rather than `if/else` branching scattered across controllers. A flag is read in one place (a config model) and consumed through the pipeline definition.

## 4. Design Review Checklist

Before finishing a change, confirm each item:

1. Does any orchestration module import a concrete SDK? (It must not.)
2. Can the new capability be added by registering a class, with zero edits to routers or streaming code?
3. Is any prompt template, SQL string, or pool setup inside a route handler? (Move it out.)
4. Does data cross a module boundary as a typed contract rather than a loose `dict`?
5. Is every URL, key, model name, and limit coming from config?
6. Does a contract test cover the new adapter?
7. Does the change respect the locked v1 decisions in `AGENTS.md` (ports `54421` and `54422`, single worker, private `documents` bucket, supported formats)?
