import pg from 'pg';
import dotenv from 'dotenv';
import path from 'path';
import { fileURLToPath } from 'url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
dotenv.config({ path: path.resolve(__dirname, '../../../.env'), quiet: true });
dotenv.config({ path: path.resolve(__dirname, '../../.env'), quiet: true });
dotenv.config({ quiet: true });

const { Pool } = pg;

function parsePositiveInt(raw, fallback) {
  const parsed = Number.parseInt(String(raw ?? ''), 10);
  return Number.isInteger(parsed) && parsed > 0 ? parsed : fallback;
}

const poolMax = parsePositiveInt(
  process.env.NODE_DB_POOL_MAX ?? process.env.DB_POOL_MAX,
  15
);
const statementTimeoutMs = parsePositiveInt(process.env.DB_STATEMENT_TIMEOUT_MS, 30000);
const idleInTxTimeoutMs = parsePositiveInt(
  process.env.DB_IDLE_IN_TRANSACTION_TIMEOUT_MS,
  30000
);
const queryTimeoutMs = parsePositiveInt(process.env.DB_QUERY_TIMEOUT_MS, 35000);

export const dbPool = new Pool({
  connectionString:
    process.env.DATABASE_URL ||
    process.env.POSTGRES_DB_URL ||
    'postgresql://postgres:postgres@localhost:54422/postgres',
  max: poolMax,
  idleTimeoutMillis: 30000,
  connectionTimeoutMillis: 10000,
  statement_timeout: statementTimeoutMs,
  idle_in_transaction_session_timeout: idleInTxTimeoutMs,
  query_timeout: queryTimeoutMs,
});

dbPool.on('error', (err) => {
  console.warn('[DBPool] Database pool connection notice:', err.message);
});

export function getPoolStats() {
  return {
    max: poolMax,
    totalCount: dbPool.totalCount,
    idleCount: dbPool.idleCount,
    waitingCount: dbPool.waitingCount,
  };
}

export async function closeDbPool() {
  await dbPool.end();
}
