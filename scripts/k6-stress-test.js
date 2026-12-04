/**
 * VectraForge Benchmark and Load Test Runner (Grafana k6)
 *
 * Exercises live VectraForge gateway and RAG service endpoints without legacy routes
 * or hardcoded LAN IPs. Supports both lightweight health/theme checks and authenticated
 * /v1 retrieval, embedding catalog, and internal RAG retrieval benchmarks.
 *
 * Usage:
 *   # Lightweight local smoke test (health + system theme)
 *   k6 run -e VUS=10 -e DURATION=15s scripts/k6-stress-test.js
 *
 *   # Developer API /v1 retrieval + models load test
 *   k6 run -e VUS=20 -e DURATION=30s \
 *     -e BACKEND_URL="http://127.0.0.1:4000" \
 *     -e API_KEY="rag_sk_live_..." \
 *     -e KB_ID="<kb-uuid>" \
 *     scripts/k6-stress-test.js
 *
 *   # Direct internal Python RAG retrieval benchmark
 *   k6 run -e VUS=8 -e DURATION=20s \
 *     -e RAG_SERVICE_URL="http://127.0.0.1:8000" \
 *     -e INTERNAL_SERVICE_SECRET="..." \
 *     -e WORKSPACE_ID="<ws-uuid>" \
 *     -e KB_ID="<kb-uuid>" \
 *     scripts/k6-stress-test.js
 */

import http from 'k6/http';
import { check, sleep } from 'k6';
import { Trend } from 'k6/metrics';

const gatewayHealthTrend = new Trend('gateway_health_duration');
const ragHealthTrend = new Trend('rag_health_duration');
const themeTrend = new Trend('system_theme_duration');
const modelsTrend = new Trend('models_catalog_duration');
const retrieveTrend = new Trend('retrieve_duration');

const BACKEND_URL = (__ENV.BACKEND_URL || 'http://127.0.0.1:4000').replace(/\/+$/, '');
const RAG_SERVICE_URL = (__ENV.RAG_SERVICE_URL || 'http://127.0.0.1:8000').replace(/\/+$/, '');
const API_KEY = (__ENV.API_KEY || '').trim();
const INTERNAL_SERVICE_SECRET = (__ENV.INTERNAL_SERVICE_SECRET || '').trim();
const WORKSPACE_ID = (__ENV.WORKSPACE_ID || '').trim();
const KB_ID = (__ENV.KB_ID || '').trim();
const RERANKER = (__ENV.RERANKER || '').trim();

const vus = __ENV.VUS ? parseInt(__ENV.VUS, 10) : 10;
const duration = __ENV.DURATION || '15s';

export const options = {
  stages: [
    { duration: '5s', target: Math.max(1, Math.floor(vus / 2)) },
    { duration, target: vus },
    { duration: '5s', target: 0 },
  ],
  thresholds: {
    http_req_failed: ['rate<0.02'],
    gateway_health_duration: ['p(95)<50'],
    rag_health_duration: ['p(95)<50'],
    system_theme_duration: ['p(95)<50'],
    retrieve_duration: ['p(95)<1500'],
  },
};

const sampleQueries = [
  'Summarize the key onboarding policy requirements and approval steps.',
  'What are the core security and compliance controls described in the documentation?',
  'Explain the procedure for handling exceptions and escalations.',
  'List the main SLA targets, timelines, and retention limits.',
  'How are permissions, access scopes, and audit logs enforced?',
];

export default function () {
  // 1. Gateway and RAG health probes
  const gwHealth = http.get(`${BACKEND_URL}/health`, { timeout: '5s' });
  check(gwHealth, { 'gateway /health 200': (r) => r.status === 200 });
  gatewayHealthTrend.add(gwHealth.timings.duration);

  const pyHealth = http.get(`${RAG_SERVICE_URL}/health`, { timeout: '5s' });
  check(pyHealth, { 'rag /health 200': (r) => r.status === 200 });
  ragHealthTrend.add(pyHealth.timings.duration);

  // 2. Non-blocking theme endpoint
  const themeRes = http.get(`${BACKEND_URL}/api/system/theme`, { timeout: '5s' });
  check(themeRes, { 'system theme 200': (r) => r.status === 200 });
  themeTrend.add(themeRes.timings.duration);

  // 3. Authenticated Developer API /v1 models + retrieval (when API_KEY is supplied)
  if (API_KEY) {
    const v1Headers = {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${API_KEY}`,
    };
    const modelsRes = http.get(`${BACKEND_URL}/v1/models/embeddings`, {
      headers: v1Headers,
      timeout: '10s',
    });
    check(modelsRes, { 'v1 models 200': (r) => r.status === 200 });
    modelsTrend.add(modelsRes.timings.duration);

    if (KB_ID) {
      const query = sampleQueries[__ITER % sampleQueries.length];
      const payload = { query, top_k: 8 };
      if (RERANKER) payload.reranker = RERANKER;
      const retRes = http.post(
        `${BACKEND_URL}/v1/kbs/${KB_ID}/retrieve`,
        JSON.stringify(payload),
        { headers: v1Headers, timeout: '30s' }
      );
      check(retRes, { 'v1 retrieve 200': (r) => r.status === 200 });
      retrieveTrend.add(retRes.timings.duration);
    }
  } else if (INTERNAL_SERVICE_SECRET && WORKSPACE_ID && KB_ID) {
    // 4. Direct internal Python RAG retrieval benchmark
    const query = sampleQueries[__ITER % sampleQueries.length];
    const payload = { workspace_id: WORKSPACE_ID, kb_id: KB_ID, query, top_k: 8 };
    if (RERANKER) payload.reranker = RERANKER;
    const retRes = http.post(
      `${RAG_SERVICE_URL}/retrieve`,
      JSON.stringify(payload),
      {
        headers: {
          'Content-Type': 'application/json',
          'X-Internal-Service-Key': INTERNAL_SERVICE_SECRET,
          'x-workspace-id': WORKSPACE_ID,
          'x-kb-id': KB_ID,
        },
        timeout: '30s',
      }
    );
    check(retRes, { 'internal /retrieve 200': (r) => r.status === 200 });
    retrieveTrend.add(retRes.timings.duration);
  }

  sleep(0.25);
}
