import express from 'express';
import multer from 'multer';
import { createClient } from '@supabase/supabase-js';
import dotenv from 'dotenv';
import crypto from 'crypto';
import { requireAuth } from '../middleware/auth.js';
import { invalidateApiKeyCache } from '../middleware/apiKeyAuth.js';
import { invalidateWorkspaceRoleCache } from '../middleware/workspaceAuth.js';
import { dbPool } from '../services/db.js';
import { purgeWorkspaceStorageBlobs } from '../services/workspaceCleanup.js';
import {
  detectImageContentType,
  isSafeExternalRedirectUrl,
  pickAvatarCandidates,
  resolveAvatarExtension,
  rewriteToPublicUrl as rewriteUrlToPublic,
} from '../utils/avatarHelpers.js';

dotenv.config({ quiet: true });

const router = express.Router();

// Bounded LRU in-memory avatar cache (capped by entry count AND total bytes)
const avatarMemoryCache = new Map(); // userId -> { buffer, contentType, etag, size, expiresAt }
const AVATAR_CACHE_TTL_MS = 15 * 60 * 1000;
const MAX_AVATAR_CACHE_ENTRIES = 200;
const MAX_AVATAR_CACHE_BYTES = 32 * 1024 * 1024;
const MAX_SINGLE_CACHED_AVATAR_BYTES = 4 * 1024 * 1024;
let avatarCacheTotalBytes = 0;

function deleteCachedAvatarEntry(userId) {
  const existing = avatarMemoryCache.get(userId);
  if (existing) {
    avatarCacheTotalBytes = Math.max(0, avatarCacheTotalBytes - existing.size);
    avatarMemoryCache.delete(userId);
  }
}

function getCachedAvatar(userId) {
  const item = avatarMemoryCache.get(userId);
  if (!item) return null;
  if (Date.now() > item.expiresAt) {
    deleteCachedAvatarEntry(userId);
    return null;
  }
  avatarMemoryCache.delete(userId);
  avatarMemoryCache.set(userId, item);
  return item;
}

function setCachedAvatar(userId, buffer, contentType, etag) {
  const size = buffer ? buffer.length : 0;
  if (size <= 0 || size > MAX_SINGLE_CACHED_AVATAR_BYTES) {
    return;
  }
  deleteCachedAvatarEntry(userId);
  const now = Date.now();
  for (const [key, entry] of avatarMemoryCache.entries()) {
    if (now > entry.expiresAt) {
      deleteCachedAvatarEntry(key);
    }
  }
  while (
    avatarMemoryCache.size >= MAX_AVATAR_CACHE_ENTRIES ||
    avatarCacheTotalBytes + size > MAX_AVATAR_CACHE_BYTES
  ) {
    const oldestKey = avatarMemoryCache.keys().next().value;
    if (oldestKey === undefined) break;
    deleteCachedAvatarEntry(oldestKey);
  }
  avatarMemoryCache.set(userId, {
    buffer,
    contentType,
    etag,
    size,
    expiresAt: now + AVATAR_CACHE_TTL_MS,
  });
  avatarCacheTotalBytes += size;
}

function invalidateCachedAvatar(userId) {
  if (userId) deleteCachedAvatarEntry(userId);
}

// In-memory profile data cache (30s TTL per user)
const profileMemoryCache = new Map();
const PROFILE_CACHE_TTL_MS = 30 * 1000;

function getCachedProfile(userId) {
  const item = profileMemoryCache.get(userId);
  if (!item) return null;
  if (Date.now() - item.timestamp > PROFILE_CACHE_TTL_MS) {
    profileMemoryCache.delete(userId);
    return null;
  }
  return item.data;
}

function setCachedProfile(userId, data) {
  if (profileMemoryCache.size > 200) {
    const oldestKey = profileMemoryCache.keys().next().value;
    if (oldestKey) profileMemoryCache.delete(oldestKey);
  }
  profileMemoryCache.set(userId, { timestamp: Date.now(), data });
}

function invalidateCachedProfile(userId) {
  if (userId) profileMemoryCache.delete(userId);
}

// Memory storage for avatar images (max 5MB, images only)
const avatarUpload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 5 * 1024 * 1024 },
  fileFilter: (req, file, cb) => {
    if (file.mimetype.startsWith('image/')) {
      cb(null, true);
    } else {
      cb(new Error('Only image files (JPEG, PNG, WEBP, GIF) are allowed'), false);
    }
  }
});

// Service-role client for admin operations (e.g. ensuring profile exists)
const supabaseAdmin = createClient(
  process.env.SUPABASE_URL || 'http://localhost:54421',
  process.env.SUPABASE_SERVICE_ROLE_KEY || 'dummy',
  {
    auth: {
      persistSession: false,
      autoRefreshToken: false,
    },
  }
);

/**
 * Returns the public-facing Supabase base URL for generating externally
 * accessible asset links. Prefers SUPABASE_PUBLIC_URL (tunnel/production URL)
 * over SUPABASE_URL (which may be localhost in local-hosted setups).
 */
function getPublicSupabaseUrl() {
  return (
    process.env.SUPABASE_PUBLIC_URL ||
    process.env.SUPABASE_URL ||
    'http://localhost:54421'
  );
}

/**
 * Rewrites any localhost:54421 / 127.0.0.1:54421 references in a URL
 * to the public Supabase URL (tunnel). Returns the URL unchanged if
 * the public URL is also localhost.
 */
function rewriteToPublicUrl(url) {
  return rewriteUrlToPublic(url, getPublicSupabaseUrl(), process.env.SUPABASE_URL || '');
}

// Ensure 'avatars' storage bucket exists and is public
async function ensureAvatarsBucket() {
  try {
    const { data: buckets, error } = await supabaseAdmin.storage.listBuckets();
    if (error) {
      console.warn('[Storage] listBuckets error:', error.message);
      return;
    }
    const bucket = buckets?.find((b) => b.name === 'avatars');
    if (!bucket) {
      await supabaseAdmin.storage.createBucket('avatars', {
        public: true,
        fileSizeLimit: 5 * 1024 * 1024,
        allowedMimeTypes: ['image/png', 'image/jpeg', 'image/webp', 'image/gif'],
      });
      console.log("[Storage] Created 'avatars' bucket with public access.");
    } else if (!bucket.public) {
      await supabaseAdmin.storage.updateBucket('avatars', { public: true });
      console.log("[Storage] Updated 'avatars' bucket to public access.");
    }
  } catch (e) {
    console.warn('[Storage] ensureAvatarsBucket note:', e.message);
  }
}
// Auto-verify bucket
ensureAvatarsBucket();

// Public route to retrieve avatar bytes directly (bypasses browser CORS & storage RLS in production)
router.get('/avatar/:userId', async (req, res) => {
  try {
    const { userId } = req.params;
    if (!userId || typeof userId !== 'string' || userId.includes('..') || userId.includes('/')) {
      return res.status(400).send('Invalid user ID');
    }

    const internalSupabaseUrl = process.env.SUPABASE_URL || '';
    res.setHeader('Cross-Origin-Resource-Policy', 'cross-origin');

    // Step 1: Check high-speed in-memory avatar cache (<1ms response time)
    const cached = getCachedAvatar(userId);
    if (cached) {
      if (req.headers['if-none-match'] === cached.etag) {
        res.setHeader('Cache-Control', 'public, max-age=0, must-revalidate');
        return res.status(304).end();
      }
      res.setHeader('Content-Type', cached.contentType);
      res.setHeader('ETag', cached.etag);
      res.setHeader('Cache-Control', 'public, max-age=0, must-revalidate');
      return res.send(cached.buffer);
    }

    // Fetch profile row early so we know which filename extension is active
    const { data: profile } = await supabaseAdmin
      .from('profiles')
      .select('avatar_url')
      .eq('id', userId)
      .maybeSingle();

    // Step 2: Try finding the file in Supabase storage via service-role (newest first)
    const { data: files } = await supabaseAdmin.storage
      .from('avatars')
      .list(userId, { limit: 20, sortBy: { column: 'updated_at', order: 'desc' } });

    const candidates = pickAvatarCandidates(files, profile?.avatar_url);
    for (const avatarFile of candidates) {
      const filePath = `${userId}/${avatarFile.name}`;
      const { data: blob, error: downloadError } = await supabaseAdmin.storage
        .from('avatars')
        .download(filePath);

      if (!downloadError && blob) {
        const buffer = Buffer.from(await blob.arrayBuffer());
        const contentType = detectImageContentType(buffer, avatarFile.name, blob.type);
        const etag = `"${crypto.createHash('md5').update(buffer).digest('hex')}"`;

        setCachedAvatar(userId, buffer, contentType, etag);

        if (req.headers['if-none-match'] === etag) {
          res.setHeader('Cache-Control', 'public, max-age=0, must-revalidate');
          return res.status(304).end();
        }

        res.setHeader('Content-Type', contentType);
        res.setHeader('ETag', etag);
        res.setHeader('Cache-Control', 'public, max-age=0, must-revalidate');
        return res.send(buffer);
      }
    }

    // Check profiles table for external OAuth avatar URL (never redirect to internal Docker URLs)
    if (isSafeExternalRedirectUrl(profile?.avatar_url, internalSupabaseUrl)) {
      res.setHeader('Cache-Control', 'no-store');
      return res.redirect(302, profile.avatar_url);
    }

    // Check auth user metadata for external OAuth avatar URL
    try {
      const { data: authUser } = await supabaseAdmin.auth.admin.getUserById(userId);
      const metaUrl = authUser?.user?.user_metadata?.avatar_url || authUser?.user?.user_metadata?.picture;
      if (isSafeExternalRedirectUrl(metaUrl, internalSupabaseUrl)) {
        res.setHeader('Cache-Control', 'no-store');
        return res.redirect(302, metaUrl);
      }
    } catch (_) { }

    return res.status(404).send('Avatar not found');
  } catch (err) {
    console.error('Error streaming avatar:', err);
    return res.status(500).send('Error streaming avatar');
  }
});

// Get current user's profile
router.get('/me', requireAuth, async (req, res) => {
  try {
    const userId = req.user.id;
    const cached = getCachedProfile(userId);
    if (cached) {
      res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
      res.setHeader('Pragma', 'no-cache');
      res.setHeader('Expires', '0');
      res.setHeader('Surrogate-Control', 'no-store');
      return res.json(cached);
    }

    let { data, error } = await req.supabase
      .from('profiles')
      .select('*')
      .eq('id', userId)
      .maybeSingle();

    if (error && error.code !== 'PGRST116') throw error;

    const metaAvatar =
      req.user.user_metadata?.avatar_url ||
      req.user.user_metadata?.picture ||
      null;

    // If profile doesn't exist yet, auto-create and persist it for this authenticated user
    if (!data) {
      const initialProfile = {
        id: userId,
        full_name: req.user.user_metadata?.full_name || '',
        avatar_url: metaAvatar,
        notification_preferences: { email: true, push: false },
        theme_preferences: 'system',
      };

      try {
        const { data: created, error: createError } = await req.supabase
          .from('profiles')
          .upsert(initialProfile, { onConflict: 'id' })
          .select()
          .maybeSingle();

        if (!createError && created) {
          data = created;
        } else {
          data = { ...initialProfile, created_at: new Date().toISOString() };
        }
      } catch (upsertErr) {
        data = { ...initialProfile, created_at: new Date().toISOString() };
      }
    }

    // Attach verified email from authenticated user token
    if (data) {
      data.email = req.user.email || '';
    }

    // If profile exists but avatar_url is empty/null, fall back to auth metadata
    if (data && !data.avatar_url && metaAvatar) {
      data.avatar_url = metaAvatar;
    }

    // Rewrite local or internal Docker Supabase origins to SUPABASE_PUBLIC_URL (tunnel)
    if (data?.avatar_url) {
      data.avatar_url = rewriteToPublicUrl(data.avatar_url);
    }

    // Store in fast memory cache for subsequent instant page navigation
    setCachedProfile(userId, data);

    // Strictly prohibit caching of user-private profile responses
    res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
    res.setHeader('Pragma', 'no-cache');
    res.setHeader('Expires', '0');
    res.setHeader('Surrogate-Control', 'no-store');
    res.json(data);
  } catch (err) {
    console.error("Error fetching profile:", err);
    res.status(500).json({ error: err.message });
  }
});

// Upload avatar for current user via service-role (guaranteed reliability)
router.post('/me/avatar', requireAuth, avatarUpload.single('avatar'), async (req, res) => {
  try {
    if (!req.file) {
      return res.status(400).json({ error: 'No image file uploaded' });
    }

    const userId = req.user.id;
    const ext = resolveAvatarExtension(req.file.originalname, req.file.mimetype);
    const fileName = `avatar.${ext}`;
    const filePath = `${userId}/${fileName}`;

    // Invalidate any existing cached avatar in memory
    invalidateCachedAvatar(userId);

    // Upload with supabaseAdmin (re-verify bucket once only if missing)
    let { error: uploadError } = await supabaseAdmin.storage
      .from('avatars')
      .upload(filePath, req.file.buffer, {
        contentType: req.file.mimetype,
        upsert: true,
      });

    if (uploadError && String(uploadError.message || '').toLowerCase().includes('not found')) {
      await ensureAvatarsBucket();
      ({ error: uploadError } = await supabaseAdmin.storage
        .from('avatars')
        .upload(filePath, req.file.buffer, {
          contentType: req.file.mimetype,
          upsert: true,
        }));
    }

    if (uploadError) {
      console.error('Avatar storage upload error in backend:', uploadError);
      return res.status(500).json({ error: uploadError.message });
    }

    // Remove stale avatar files with older extensions so Storage only keeps the active avatar
    try {
      const { data: existingFiles } = await supabaseAdmin.storage
        .from('avatars')
        .list(userId, { limit: 20 });
      const stalePaths = (existingFiles || [])
        .filter((f) => f.name && f.name !== fileName && f.name !== '.emptyFolderPlaceholder')
        .map((f) => `${userId}/${f.name}`);
      if (stalePaths.length > 0) {
        await supabaseAdmin.storage.from('avatars').remove(stalePaths);
      }
    } catch (cleanupErr) {
      console.warn('Could not clean up stale avatar extensions:', cleanupErr.message);
    }

    const { data: urlData } = supabaseAdmin.storage
      .from('avatars')
      .getPublicUrl(filePath);

    const newAvatarUrl = rewriteToPublicUrl(`${urlData.publicUrl}?t=${Date.now()}`);

    // Upsert into profiles table
    const { data: profile, error: profileError } = await supabaseAdmin
      .from('profiles')
      .upsert({ id: userId, avatar_url: newAvatarUrl }, { onConflict: 'id' })
      .select()
      .maybeSingle();

    if (profileError) {
      console.error('Failed to update profile record:', profileError);
    }

    // Keep Supabase auth user metadata in sync
    try {
      await supabaseAdmin.auth.admin.updateUserById(userId, {
        user_metadata: {
          ...req.user.user_metadata,
          avatar_url: newAvatarUrl
        }
      });
    } catch (metaErr) {
      console.warn('Could not sync user auth metadata:', metaErr);
    }

    invalidateCachedProfile(userId);
    return res.json({
      success: true,
      avatar_url: newAvatarUrl,
      profile: profile || { id: userId, avatar_url: newAvatarUrl }
    });
  } catch (err) {
    console.error('Error handling avatar upload:', err);
    return res.status(500).json({ error: err.message });
  }
});

// Update (or create) user settings — upsert to handle missing profile rows
router.patch('/me', requireAuth, async (req, res) => {
  try {
    const userId = req.user.id;
    const {
      full_name,
      avatar_url,
      notification_preferences,
      theme_preferences
    } = req.body;

    // Invalidate avatar and profile cache
    invalidateCachedProfile(userId);
    if (avatar_url !== undefined) {
      invalidateCachedAvatar(userId);
    }

    const updates = { id: userId };
    if (full_name !== undefined) updates.full_name = full_name;
    if (avatar_url !== undefined) updates.avatar_url = avatar_url;
    if (notification_preferences !== undefined) updates.notification_preferences = notification_preferences;
    if (theme_preferences !== undefined) updates.theme_preferences = theme_preferences;

    // Use request-scoped RLS client (profiles_insert_self + profiles_update_self) — no admin fallback
    const { data, error } = await req.supabase
      .from('profiles')
      .upsert(updates, { onConflict: 'id' })
      .select()
      .maybeSingle();

    if (error) throw error;

    // Sync auth user metadata if fields like full_name or avatar_url changed
    try {
      const metaUpdates = {};
      if (full_name !== undefined) metaUpdates.full_name = full_name;
      if (avatar_url !== undefined) metaUpdates.avatar_url = avatar_url;

      if (Object.keys(metaUpdates).length > 0) {
        await supabaseAdmin.auth.admin.updateUserById(userId, {
          user_metadata: {
            ...req.user.user_metadata,
            ...metaUpdates
          }
        });
      }
    } catch (metaErr) {
      console.warn('Could not sync user auth metadata:', metaErr);
    }

    res.json(data);
  } catch (err) {
    console.error("Error updating profile:", err);
    res.status(500).json({ error: err.message });
  }
});

/**
 * DELETE /api/profiles/me
 * Permanently deletes the authenticated user's account safely in a multi-tenant workspace model:
 *  1. Blocks deletion (409) if the user is the sole owner of any multi-member workspace.
 *  2. Transfers `workspaces.owner_id` to another existing owner on shared workspaces with >=2 owners.
 *  3. Purges private `documents` Storage blobs for all solo workspaces BEFORE DB cascade.
 *  4. Deletes solo workspaces, remaining memberships, avatar blobs, profile row, and auth user.
 */
router.delete('/me', requireAuth, async (req, res, next) => {
  try {
    const userId = req.user.id;

    // 1. Inspect all workspaces owned by this user (via workspaces.owner_id or owner role)
    const { rows: ownedWorkspaces } = await dbPool.query(
      `SELECT
         w.id,
         w.name,
         w.owner_id,
         (SELECT COUNT(*)::int FROM public.workspace_members m WHERE m.workspace_id = w.id) AS total_members,
         (SELECT COUNT(*)::int FROM public.workspace_members m
           WHERE m.workspace_id = w.id AND m.role = 'owner' AND m.user_id <> $1::uuid) AS other_owners,
         (SELECT m.user_id FROM public.workspace_members m
           WHERE m.workspace_id = w.id AND m.role = 'owner' AND m.user_id <> $1::uuid
           ORDER BY m.created_at ASC
           LIMIT 1) AS replacement_owner_id
       FROM public.workspaces w
       LEFT JOIN public.workspace_members wm
         ON wm.workspace_id = w.id AND wm.user_id = $1::uuid
       WHERE w.owner_id = $1::uuid OR wm.role = 'owner'`,
      [userId]
    );

    const blockingWorkspaces = ownedWorkspaces.filter(
      (ws) => ws.total_members > 1 && ws.other_owners === 0
    );

    if (blockingWorkspaces.length > 0) {
      const names = blockingWorkspaces.map((w) => `"${w.name}"`).join(', ');
      return res.status(409).json({
        error: `Cannot delete account while you are the sole owner of shared workspace(s): ${names}. Promote another member to owner or remove other members first.`,
        code: 'SOLE_OWNER_OF_SHARED_WORKSPACE',
        details: {
          workspaces: blockingWorkspaces.map((w) => ({ id: w.id, name: w.name })),
        },
      });
    }

    const soloWorkspaceIds = ownedWorkspaces
      .filter((ws) => ws.total_members <= 1)
      .map((ws) => ws.id);

    const transferableWorkspaces = ownedWorkspaces.filter(
      (ws) => ws.total_members > 1 && ws.other_owners > 0 && ws.owner_id === userId && ws.replacement_owner_id
    );

    // 2. Purge private Supabase Storage blobs in solo workspaces BEFORE deleting DB rows
    if (soloWorkspaceIds.length > 0) {
      const cleanup = await purgeWorkspaceStorageBlobs(soloWorkspaceIds);
      if (cleanup.errors.length > 0) {
        console.warn('[Profiles] Document storage cleanup warnings during account deletion:', cleanup.errors);
      }
    }

    // 3. Remove avatar storage files under `${userId}/`
    try {
      const { data: avatarFiles } = await supabaseAdmin.storage
        .from('avatars')
        .list(userId, { limit: 20 });
      if (avatarFiles && avatarFiles.length > 0) {
        const filePaths = avatarFiles.map((f) => `${userId}/${f.name}`);
        await supabaseAdmin.storage.from('avatars').remove(filePaths);
      }
    } catch (storageErr) {
      console.warn('Avatar storage cleanup warning during account deletion:', storageErr.message);
    }

    // 4. Atomically transfer shared workspace owner_id, delete solo workspaces, memberships & profile
    const client = await dbPool.connect();
    try {
      await client.query('BEGIN');

      for (const ws of transferableWorkspaces) {
        await client.query(
          `UPDATE public.workspaces
              SET owner_id = $2::uuid
            WHERE id = $1::uuid AND owner_id = $3::uuid`,
          [ws.id, ws.replacement_owner_id, userId]
        );
      }

      if (soloWorkspaceIds.length > 0) {
        await client.query(
          `DELETE FROM public.workspaces WHERE id = ANY($1::uuid[])`,
          [soloWorkspaceIds]
        );
      }

      await client.query(
        `DELETE FROM public.workspace_members WHERE user_id = $1::uuid`,
        [userId]
      );

      await client.query(
        `DELETE FROM public.profiles WHERE id = $1::uuid`,
        [userId]
      );

      await client.query('COMMIT');
    } catch (dbErr) {
      await client.query('ROLLBACK');
      throw dbErr;
    } finally {
      client.release();
    }

    // 5. Invalidate memory and auth caches
    invalidateCachedAvatar(userId);
    invalidateCachedProfile(userId);
    invalidateWorkspaceRoleCache(null, userId);
    for (const wsId of soloWorkspaceIds) {
      invalidateWorkspaceRoleCache(wsId);
      invalidateApiKeyCache({ workspaceId: wsId });
    }

    // 6. Permanently delete user from Supabase auth.users
    const { error: authDeleteError } = await supabaseAdmin.auth.admin.deleteUser(userId);
    if (authDeleteError) {
      console.error('Auth admin deleteUser error:', authDeleteError);
      return res.status(500).json({
        error: authDeleteError.message || 'Failed to delete auth user.',
        code: 'AUTH_DELETE_FAILED',
      });
    }

    return res.json({
      success: true,
      message: 'Account successfully deleted.',
      deleted_workspaces: soloWorkspaceIds.length,
    });
  } catch (err) {
    return next(err);
  }
});

export default router;
