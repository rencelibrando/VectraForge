import crypto from 'crypto';
import { performance } from 'node:perf_hooks';
import express from 'express';
import cors from 'cors';
import dotenv from 'dotenv';
import { setupProxies } from './src/routes/proxy.js';
import adminRuntimeRoutes from './src/routes/adminRuntime.js';
import alertRoutes from './src/routes/alerts.js';
import analyticsRoutes from './src/routes/analytics.js';
import apiKeyRoutes from './src/routes/apiKeys.js';
import auditLogRoutes from './src/routes/auditLogs.js';
import blueprintRoutes from './src/routes/blueprints.js';
import documentRoutes, { documentPreviewRouter } from './src/routes/documents.js';
import documentsHubRoutes from './src/routes/documentsHub.js';
import evaluationRoutes from './src/routes/evaluations.js';
import evaluationsHubRoutes from './src/routes/evaluationsHub.js';
import jobsRoutes from './src/routes/jobs.js';
import kbVersionRoutes from './src/routes/kbVersions.js';
import knowledgeBaseRoutes from './src/routes/knowledgeBases.js';
import llmConnectionRoutes from './src/routes/llmConnections.js';
import modelRoutes from './src/routes/models.js';
import profileRoutes from './src/routes/profiles.js';
import sessionRoutes from './src/routes/sessions.js';
import systemRoutes from './src/routes/system.js';
import tracesRoutes from './src/routes/traces.js';
import v1Routes from './src/routes/v1.js';
import webhookRoutes from './src/routes/webhooks.js';
import workspaceBackupRoutes from './src/routes/workspaceBackups.js';
import workspaceEmbeddingComputeRoutes from './src/routes/workspaceEmbeddingCompute.js';
import workspaceRuntimeRoutes from './src/routes/workspaceRuntime.js';
import workspaceRoutes from './src/routes/workspaces.js';
import {
  startUsageRestrictionListener,
  stopUsageRestrictionListener,
} from './src/middleware/usageRestrictionGuard.js';
import {
  startWorkspaceBackupScheduler,
  stopWorkspaceBackupScheduler,
} from './src/services/backups/workspaceBackupRunner.js';
import { closeDbPool } from './src/services/db.js';
import path from 'path';
import { fileURLToPath } from 'url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const rootEnvPath = path.resolve(__dirname, '..', '.env');
dotenv.config({ path: rootEnvPath, quiet: true });
dotenv.config({ quiet: true });

const app = express();
const port = process.env.PORT || 4010;
const jsonBodyLimit = process.env.JSON_BODY_LIMIT || '1mb';

if (!process.env.TZ) {
  process.env.TZ = Intl.DateTimeFormat().resolvedOptions().timeZone || 'Asia/Manila';
}

// Format local timestamp as YYYY-MM-DD HH:mm:ss matching the real current time
export function getLocalTimestamp(date = new Date()) {
  const pad = (n) => (n < 10 ? '0' + n : '' + n);
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`;
}

const originalLog = console.log;
const originalWarn = console.warn;
const originalError = console.error;

function prependTimestamp(args) {
  if (args.length === 0) return args;
  if (typeof args[0] === 'string' && /^\[?\d{4}-\d{2}-\d{2}/.test(args[0])) {
    return args;
  }
  return [getLocalTimestamp(), ...args];
}

console.log = (...args) => originalLog(...prependTimestamp(args));
console.warn = (...args) => originalWarn(...prependTimestamp(args));
console.error = (...args) => originalError(...prependTimestamp(args));

// Request ID correlation and high-signal HTTP request timing logger (including aborted requests)
app.use((req, res, next) => {
  const incomingId = req.headers['x-request-id'];
  const requestId =
    typeof incomingId === 'string' && incomingId.trim().length > 0 && incomingId.trim().length <= 128
      ? incomingId.trim()
      : crypto.randomUUID();
  req.requestId = requestId;
  res.setHeader('X-Request-Id', requestId);

  const startMs = performance.now();
  let logged = false;

  const emitLog = (aborted) => {
    if (logged) return;
    logged = true;
    const duration = Math.round(performance.now() - startMs);
    const url = req.originalUrl || req.url;
    const pathname = url.split('?')[0];
    const status = res.statusCode;

    // Filter out high-frequency polling and CORS preflights on success
    if (
      !aborted &&
      (req.method === 'OPTIONS' ||
        ((pathname === '/api/system/online-users' ||
          pathname === '/api/system/heartbeat' ||
          pathname === '/api/system/offline' ||
          pathname === '/api/system/queue' ||
          pathname === '/api/jobs/summary' ||
          /^\/api\/workspaces\/[0-9a-f-]+\/presence$/i.test(pathname) ||
          pathname === '/health' ||
          pathname === '/') &&
          status < 400))
    ) {
      return;
    }

    const timestamp = getLocalTimestamp();
    const method = req.method;
    const actorTag = req.user
      ? ` [${req.user.email || req.user.id}]`
      : req.apiKey
        ? ` [api-key:${req.apiKey.key_prefix}]`
        : '';
    const abortTag = aborted ? ' [aborted]' : '';
    console.log(
      `${timestamp} [HTTP] [reqId=${requestId}] ${method} ${url} ${status} in ${duration}ms${abortTag}${actorTag}`
    );
  };

  res.on('finish', () => emitLog(false));
  res.on('close', () => {
    if (!res.writableEnded) emitLog(true);
  });
  next();
});

const allowedOrigins = process.env.ALLOWED_ORIGINS
  ? process.env.ALLOWED_ORIGINS.split(',').map((o) => o.trim())
  : '*';

app.use(
  cors({
    origin: (origin, callback) => {
      if (
        !origin ||
        allowedOrigins === '*' ||
        allowedOrigins.includes('*') ||
        allowedOrigins.includes(origin)
      ) {
        return callback(null, true);
      }
      return callback(new Error('Not allowed by CORS'));
    },
    credentials: true,
    exposedHeaders: [
      'X-Request-Id',
      'X-RateLimit-Limit',
      'X-RateLimit-Remaining',
      'X-RateLimit-Reset',
      'Retry-After',
    ],
  })
);

app.disable('x-powered-by');
app.use((_req, res, next) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
  res.setHeader('X-Frame-Options', 'SAMEORIGIN');
  if (process.env.NODE_ENV === 'production') {
    res.setHeader('Strict-Transport-Security', 'max-age=31536000; includeSubDomains');
  }
  next();
});

app.use(express.json({ limit: jsonBodyLimit }));

// Mount RAG chat/retrieve/stream gateway routes after JSON body parsing (uses Node 22 native fetch streaming)
setupProxies(app);

// Apply internal routes
app.use('/api/workspaces/:workspaceId/audit-logs', auditLogRoutes);
app.use('/api/workspaces/:workspaceId/runtime', workspaceRuntimeRoutes);
app.use('/api/workspaces/:workspaceId/embedding-compute', workspaceEmbeddingComputeRoutes);
app.use('/api/workspaces/:workspaceId/backups', workspaceBackupRoutes);
app.use('/api/workspaces', workspaceRoutes);
app.use('/api/kbs', knowledgeBaseRoutes);
app.use('/api/kbs/:kbId/versions', kbVersionRoutes);
app.use('/api/kbs/:kbId/documents', documentRoutes);
app.use('/api/kbs/:kbId', evaluationRoutes);
app.use('/api/blueprints', blueprintRoutes);
app.use('/api/webhooks', webhookRoutes);
app.use('/api/alerts', alertRoutes);
app.use('/api/models', modelRoutes);
app.use('/api/llm-connections', llmConnectionRoutes);
app.use('/api/api-keys', apiKeyRoutes);
app.use('/api/analytics', analyticsRoutes);
app.use('/api/jobs', jobsRoutes);
app.use('/api/traces', tracesRoutes);
app.use('/api/evaluations', evaluationsHubRoutes);
app.use('/api/documents', documentsHubRoutes);
app.use('/api/documents', documentPreviewRouter);
app.use('/api/profiles', profileRoutes);
app.use('/api/sessions', sessionRoutes);
app.use('/api/system', systemRoutes);
app.use('/api/admin', adminRuntimeRoutes);
app.use('/v1', v1Routes);

app.get('/', (_req, res) => {
  res.status(200).json({ status: 'ok', service: 'vectraforge-gateway' });
});

app.get('/health', (_req, res) => {
  res.status(200).json({ status: 'ok', service: 'vectraforge-gateway' });
});

// Express 5 global 4-argument JSON error handler (prevents HTML stack traces)
// eslint-disable-next-line no-unused-vars
app.use((err, req, res, next) => {
  if (res.headersSent) {
    return next(err);
  }

  // Malformed JSON request body
  if (err instanceof SyntaxError && err.status === 400 && 'body' in err) {
    return res.status(400).json({
      error: 'Malformed JSON payload',
      code: 'INVALID_JSON',
    });
  }

  // Multer upload validation / limit errors
  if (err && err.name === 'MulterError') {
    const isSize = err.code === 'LIMIT_FILE_SIZE';
    const isCount = err.code === 'LIMIT_FILE_COUNT';
    return res.status(isSize ? 413 : 400).json({
      error: isSize
        ? 'File exceeds the 50MB maximum size limit.'
        : isCount
          ? 'Too many files in a single request. Split the upload into smaller batches or raise MAX_UPLOAD_FILES_PER_REQUEST.'
          : err.message || 'File upload error',
      code: err.code || 'UPLOAD_ERROR',
    });
  }

  // CORS origin rejection
  if (err && err.message === 'Not allowed by CORS') {
    return res.status(403).json({
      error: 'Origin not allowed by CORS policy',
      code: 'CORS_FORBIDDEN',
    });
  }

  const rawStatus = err?.status || err?.statusCode || 500;
  const status =
    Number.isInteger(rawStatus) && rawStatus >= 400 && rawStatus < 600 ? rawStatus : 500;
  const code =
    err?.code ||
    (status === 400
      ? 'BAD_REQUEST'
      : status === 401
        ? 'UNAUTHORIZED'
        : status === 403
          ? 'FORBIDDEN'
          : status === 404
            ? 'NOT_FOUND'
            : 'INTERNAL_SERVER_ERROR');

  if (status >= 500) {
    console.error(`[Gateway Error] [reqId=${req.requestId || 'unknown'}]:`, err);
  }

  const isProduction = process.env.NODE_ENV === 'production';
  const message =
    status >= 500 && isProduction
      ? 'Internal server error'
      : err?.message || 'An unexpected error occurred';

  return res.status(status).json({
    error: message,
    code,
  });
});

export { app };

const isDirectRun = process.argv[1] && path.resolve(process.argv[1]) === __filename;
if (isDirectRun) {
  startWorkspaceBackupScheduler();
  void startUsageRestrictionListener();
  const server = app.listen(port, () => {
    console.log(
      `${getLocalTimestamp()} [SYSTEM] Backend Node Gateway running on port ${port} (${process.env.TZ})`
    );
  });

  // Configure robust HTTP socket timeouts for reverse proxies and tunnels
  server.keepAliveTimeout = 65000;
  server.headersTimeout = 66000;
  server.requestTimeout = 300000;

  let shuttingDown = false;
  const gracefulShutdown = (signal) => {
    if (shuttingDown) return;
    shuttingDown = true;
    stopWorkspaceBackupScheduler();
    void stopUsageRestrictionListener();
    console.log(`[SYSTEM] Received ${signal}; draining connections and closing DB pool...`);
    const forceTimer = setTimeout(() => {
      console.error('[SYSTEM] Forced shutdown after drain timeout.');
      process.exit(1);
    }, 10000);
    if (typeof forceTimer.unref === 'function') forceTimer.unref();

    server.close(async () => {
      try {
        await closeDbPool();
      } catch (err) {
        console.warn('[SYSTEM] Error closing DB pool:', err?.message || err);
      }
      process.exit(0);
    });
  };

  process.on('SIGTERM', () => gracefulShutdown('SIGTERM'));
  process.on('SIGINT', () => gracefulShutdown('SIGINT'));
}
