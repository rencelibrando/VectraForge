import { dbPool } from './db.js';

// In-memory active heartbeats map (bounded to prevent unbounded growth)
// userId -> { userId, email, fullName, ip, client, lastActive, action }
const inMemoryHeartbeats = new Map();
const MAX_HEARTBEAT_ENTRIES = 5000;
const HEARTBEAT_TTL_MS = 90_000;
const DB_PRESENCE_THROTTLE_MS = 25_000;
const lastDbPresenceWrite = new Map();
const externalUserHeartbeats = new Map();
const lastExternalDbWrite = new Map();
const EXTERNAL_LIVE_TTL_MS = 300_000;
const EXTERNAL_RECENT_TTL_MS = 900_000;
const EXTERNAL_DB_THROTTLE_MS = 15_000;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

// Short cache for background database sessions to prevent thousands of simultaneous JOINs under stress load
let cachedDbSessions = [];
let cachedDbSessionsExpiry = 0;
const DB_SESSIONS_TTL_MS = 2000;

// Helper to simplify user-agent string
export function parseClientDevice(userAgent) {
  if (!userAgent) return 'Web Client';
  const ua = userAgent.toLowerCase();
  let os = 'Unknown OS';
  if (ua.includes('iphone') || ua.includes('ipad')) os = 'iOS';
  else if (ua.includes('android')) os = 'Android';
  else if (ua.includes('macintosh') || ua.includes('mac os')) os = 'macOS';
  else if (ua.includes('windows')) os = 'Windows';
  else if (ua.includes('linux')) os = 'Linux';

  let browser = 'Browser';
  if (ua.includes('edg')) browser = 'Edge';
  else if (ua.includes('chrome') || ua.includes('crios')) browser = 'Chrome';
  else if (ua.includes('firefox') || ua.includes('fxios')) browser = 'Firefox';
  else if (ua.includes('safari') && !ua.includes('chrome')) browser = 'Safari';
  else if (ua.includes('curl')) browser = 'CLI/curl';

  return `${browser} (${os})`;
}

export function sanitizeCurrentView(raw) {
  if (typeof raw !== 'string') return 'Active';
  const cleaned = raw
    .replace(/[\x00-\x1F\x7F]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 40);
  return cleaned || 'Active';
}

export class PresenceService {
  /**
   * Touch or register a user's active presence
   */
  static touch(user, req, action = null, options = {}) {
    if (!user || !user.id) return;

    const userId = user.id;
    const prev = inMemoryHeartbeats.get(userId) || null;
    const email = user.email || '';
    const fullName =
      user.user_metadata?.full_name ||
      (email ? email.split('@')[0] : 'User');

    let ip = '127.0.0.1';
    if (req) {
      ip =
        req.headers['x-forwarded-for']?.split(',')[0].trim() ||
        req.socket?.remoteAddress ||
        req.ip ||
        '127.0.0.1';
    }
    // Clean ipv6 loopback or prefix
    if (ip === '::1' || ip === '::ffff:127.0.0.1') ip = '127.0.0.1';
    if (ip.startsWith('::ffff:')) ip = ip.substring(7);

    const client = parseClientDevice(req?.headers?.['user-agent']);
    const hasExplicitView =
      (options && Object.prototype.hasOwnProperty.call(options, 'currentView') && options.currentView) ||
      (typeof action === 'string' && action.trim().length > 0);
    const safeView = hasExplicitView
      ? sanitizeCurrentView(options?.currentView || action)
      : prev?.currentView || 'Active';

    let workspaceId = prev?.workspaceId || null;
    if (options && Object.prototype.hasOwnProperty.call(options, 'workspaceId')) {
      workspaceId =
        typeof options.workspaceId === 'string' && options.workspaceId.trim()
          ? options.workspaceId.trim()
          : null;
    }

    const now = Date.now();
    if (inMemoryHeartbeats.has(userId)) {
      inMemoryHeartbeats.delete(userId);
    } else if (inMemoryHeartbeats.size >= MAX_HEARTBEAT_ENTRIES) {
      for (const [key, rec] of inMemoryHeartbeats.entries()) {
        if (now - rec.lastActive > HEARTBEAT_TTL_MS) {
          inMemoryHeartbeats.delete(key);
        }
      }
      while (inMemoryHeartbeats.size >= MAX_HEARTBEAT_ENTRIES) {
        const oldestKey = inMemoryHeartbeats.keys().next().value;
        if (oldestKey === undefined) break;
        inMemoryHeartbeats.delete(oldestKey);
      }
    }

    inMemoryHeartbeats.set(userId, {
      userId,
      email,
      fullName,
      ip,
      client,
      lastActive: now,
      action: safeView,
      workspaceId,
      currentView: safeView,
    });

    if (UUID_RE.test(String(userId))) {
      const lastWritten = lastDbPresenceWrite.get(userId) || 0;
      const viewChanged = prev && prev.currentView !== safeView;
      if (viewChanged || now - lastWritten >= DB_PRESENCE_THROTTLE_MS) {
        if (lastDbPresenceWrite.size > MAX_HEARTBEAT_ENTRIES) {
          lastDbPresenceWrite.clear();
        }
        lastDbPresenceWrite.set(userId, now);
        const safeWsId = workspaceId && UUID_RE.test(String(workspaceId)) ? workspaceId : null;
        dbPool
          .query(
            `INSERT INTO public.user_presence (
               user_id, email, full_name, ip_address, client_device, current_view, workspace_id, last_active_at
             )
             VALUES ($1::uuid, $2, $3, $4, $5, $6, $7::uuid, NOW())
             ON CONFLICT (user_id) DO UPDATE SET
               email = EXCLUDED.email,
               full_name = EXCLUDED.full_name,
               ip_address = EXCLUDED.ip_address,
               client_device = EXCLUDED.client_device,
               current_view = EXCLUDED.current_view,
               workspace_id = COALESCE(EXCLUDED.workspace_id, public.user_presence.workspace_id),
               last_active_at = NOW()`,
            [userId, email, fullName, ip, client, safeView, safeWsId]
          )
          .catch(() => {});
      }
    }
  }

  /**
   * Track an external /v1 API end-user's name, email, and latest activity for a workspace.
   */
  static touchExternalUser({
    workspaceId,
    apiKeyId = null,
    endUserId = null,
    fullName = null,
    email = null,
    activity = 'API Request',
    kbId = null,
  }) {
    if (!workspaceId || !UUID_RE.test(String(workspaceId))) return;

    const cleanEmail = typeof email === 'string' ? email.trim().slice(0, 254) : '';
    const cleanName = typeof fullName === 'string' ? fullName.trim().slice(0, 120) : '';
    const rawEndUserId = typeof endUserId === 'string' ? endUserId.trim().slice(0, 128) : '';
    const resolvedExtId =
      rawEndUserId && rawEndUserId !== 'anon'
        ? rawEndUserId
        : cleanEmail
          ? `email:${cleanEmail.toLowerCase()}`.slice(0, 128)
          : '';
    if (!resolvedExtId) return;

    const safeActivity = sanitizeCurrentView(activity || 'API Request');
    const safeKbId = kbId && UUID_RE.test(String(kbId)) ? String(kbId) : null;
    const safeApiKeyId = apiKeyId && UUID_RE.test(String(apiKeyId)) ? String(apiKeyId) : null;
    const mapKey = `${workspaceId}:${resolvedExtId}`;
    const prev = externalUserHeartbeats.get(mapKey) || null;
    const now = Date.now();

    if (externalUserHeartbeats.has(mapKey)) {
      externalUserHeartbeats.delete(mapKey);
    } else if (externalUserHeartbeats.size >= MAX_HEARTBEAT_ENTRIES) {
      for (const [key, rec] of externalUserHeartbeats.entries()) {
        if (now - rec.lastActive > EXTERNAL_RECENT_TTL_MS) {
          externalUserHeartbeats.delete(key);
        }
      }
      while (externalUserHeartbeats.size >= MAX_HEARTBEAT_ENTRIES) {
        const oldestKey = externalUserHeartbeats.keys().next().value;
        if (oldestKey === undefined) break;
        externalUserHeartbeats.delete(oldestKey);
      }
    }

    const effectiveName = cleanName || prev?.fullName || (cleanEmail ? cleanEmail.split('@')[0] : null);
    const effectiveEmail = cleanEmail || prev?.email || null;

    externalUserHeartbeats.set(mapKey, {
      workspaceId,
      externalUserId: resolvedExtId,
      fullName: effectiveName,
      email: effectiveEmail,
      apiKeyId: safeApiKeyId || prev?.apiKeyId || null,
      lastActivity: safeActivity,
      kbId: safeKbId || prev?.kbId || null,
      lastActive: now,
    });

    const lastWritten = lastExternalDbWrite.get(mapKey) || 0;
    const changed = !prev || prev.lastActivity !== safeActivity || prev.kbId !== safeKbId;
    if (changed || now - lastWritten >= EXTERNAL_DB_THROTTLE_MS) {
      if (lastExternalDbWrite.size > MAX_HEARTBEAT_ENTRIES) {
        lastExternalDbWrite.clear();
      }
      lastExternalDbWrite.set(mapKey, now);
      dbPool
        .query(
          `INSERT INTO public.external_user_presence (
             workspace_id, external_user_id, full_name, email, api_key_id, last_activity, last_kb_id, last_active_at
           )
           VALUES ($1::uuid, $2, $3, $4, $5::uuid, $6, $7::uuid, NOW())
           ON CONFLICT (workspace_id, external_user_id) DO UPDATE SET
             full_name = COALESCE(NULLIF(EXCLUDED.full_name, ''), public.external_user_presence.full_name),
             email = COALESCE(NULLIF(EXCLUDED.email, ''), public.external_user_presence.email),
             api_key_id = COALESCE(EXCLUDED.api_key_id, public.external_user_presence.api_key_id),
             last_activity = EXCLUDED.last_activity,
             last_kb_id = COALESCE(EXCLUDED.last_kb_id, public.external_user_presence.last_kb_id),
             last_active_at = NOW()`,
          [
            workspaceId,
            resolvedExtId,
            effectiveName,
            effectiveEmail,
            safeApiKeyId,
            safeActivity,
            safeKbId,
          ]
        )
        .catch(() => {});
    }
  }

  /**
   * Get live workspace-scoped online members without exposing IPs or user-agents.
   */
  static async getWorkspaceOnlineMembers(workspaceId, currentUserId = null) {
    if (!workspaceId) {
      return { online_count: 0, members: [] };
    }
    const now = Date.now();
    const activeByUserId = new Map();

    for (const [userId, record] of inMemoryHeartbeats.entries()) {
      const elapsedSec = Math.floor((now - record.lastActive) / 1000);
      if (elapsedSec > 90) {
        inMemoryHeartbeats.delete(userId);
        continue;
      }
      if (record.workspaceId === workspaceId) {
        activeByUserId.set(userId, {
          currentView: record.currentView || record.action || 'Active',
          lastSeenSec: Math.max(0, elapsedSec),
          fallbackName: record.fullName || 'Member',
        });
      }
    }

    if (activeByUserId.size === 0) {
      return { online_count: 0, members: [] };
    }

    const activeUserIds = Array.from(activeByUserId.keys());
    const { rows } = await dbPool.query(
      `SELECT
         wm.user_id,
         wm.role,
         p.full_name,
         p.avatar_url
       FROM public.workspace_members wm
       LEFT JOIN public.profiles p ON p.id = wm.user_id
       WHERE wm.workspace_id = $1::uuid
         AND wm.user_id = ANY($2::uuid[])`,
      [workspaceId, activeUserIds]
    );

    const members = rows
      .map((row) => {
        const hb = activeByUserId.get(row.user_id);
        return {
          user_id: row.user_id,
          full_name: row.full_name || hb?.fallbackName || 'Member',
          avatar_url: row.avatar_url || null,
          role: row.role,
          current_view: hb?.currentView || 'Active',
          last_seen_sec: hb?.lastSeenSec ?? 0,
          is_current_user: Boolean(currentUserId && row.user_id === currentUserId),
        };
      })
      .sort((a, b) => {
        if (a.is_current_user !== b.is_current_user) {
          return a.is_current_user ? -1 : 1;
        }
        return a.last_seen_sec - b.last_seen_sec;
      });

    return {
      online_count: members.length,
      members,
    };
  }

  /**
   * Mark user explicitly offline (e.g. on logout)
   */
  static setOffline(userId) {
    if (userId) {
      inMemoryHeartbeats.delete(userId);
      lastDbPresenceWrite.delete(userId);
      if (UUID_RE.test(String(userId))) {
        dbPool
          .query(`DELETE FROM public.user_presence WHERE user_id = $1::uuid`, [userId])
          .catch(() => {});
      }
    }
  }

  /**
   * Get all currently online and recently active users
   */
  static async getOnlineUsers() {
    const now = Date.now();
    const resultUsers = new Map();

    // 1. Prune and ingest active in-memory heartbeats (within last 90 seconds)
    for (const [userId, record] of inMemoryHeartbeats.entries()) {
      const elapsedSec = Math.floor((now - record.lastActive) / 1000);
      if (elapsedSec <= 90) {
        resultUsers.set(userId, {
          userId: record.userId,
          email: record.email,
          fullName: record.fullName,
          ip: record.ip,
          client: record.client,
          lastSeenSec: elapsedSec,
          status: record.action || 'Active',
          isLiveHeartbeat: true,
        });
      } else {
        inMemoryHeartbeats.delete(userId);
      }
    }

    // 2. Query Supabase Postgres for active sessions in last 30 minutes (cached 2s)
    try {
      let rows = cachedDbSessions;
      if (now >= cachedDbSessionsExpiry) {
        const dbQuery = `
          SELECT DISTINCT ON (s.user_id)
            s.user_id,
            u.email,
            COALESCE(u.raw_user_meta_data->>'full_name', split_part(u.email, '@', 1)) as full_name,
            ROUND(EXTRACT(EPOCH FROM (NOW() - s.updated_at)))::int as last_seen_sec,
            COALESCE(host(s.ip), 'local') as ip,
            s.user_agent
          FROM auth.sessions s
          JOIN auth.users u ON u.id = s.user_id
          WHERE s.updated_at >= NOW() - INTERVAL '30 minutes'
          ORDER BY s.user_id, s.updated_at DESC;
        `;
        const dbRes = await dbPool.query(dbQuery);
        rows = dbRes.rows || [];
        cachedDbSessions = rows;
        cachedDbSessionsExpiry = now + DB_SESSIONS_TTL_MS;
      }

      for (const row of rows) {
        const userId = row.user_id;
        const lastSeen = Math.max(0, parseInt(row.last_seen_sec, 10) || 0);

        if (!resultUsers.has(userId)) {
          let statusText = 'Active';
          if (lastSeen > 300) {
            statusText = `Idle (${Math.floor(lastSeen / 60)}m ago)`;
          } else if (lastSeen > 60) {
            statusText = `Idle (${lastSeen}s ago)`;
          }

          resultUsers.set(userId, {
            userId: row.user_id,
            email: row.email,
            fullName: row.full_name || row.email,
            ip: row.ip || 'local',
            client: parseClientDevice(row.user_agent),
            lastSeenSec: lastSeen,
            status: statusText,
            isLiveHeartbeat: lastSeen <= 90,
          });
        }
      }
    } catch (err) {
      // If DB query fails, in-memory heartbeats are still returned
      console.warn('[PresenceService] Warning querying DB for sessions:', err.message);
    }

    const usersList = Array.from(resultUsers.values()).sort(
      (a, b) => a.lastSeenSec - b.lastSeenSec
    );

    return {
      onlineCount: usersList.length,
      users: usersList,
      timestamp: new Date().toISOString(),
    };
  }
}
