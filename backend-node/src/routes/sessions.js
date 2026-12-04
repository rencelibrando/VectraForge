import express from 'express';
import { requireAuth } from '../middleware/auth.js';
import { isValidUuid, requireWorkspaceRole } from '../middleware/workspaceAuth.js';

const router = express.Router();

async function enrichSessions(supabase, workspaceId, sessions) {
  if (!Array.isArray(sessions) || sessions.length === 0) {
    return [];
  }

  const kbIds = [...new Set(sessions.map((s) => s.kb_id).filter(Boolean))];
  const llmIds = [...new Set(sessions.map((s) => s.llm_connection_id).filter(Boolean))];

  const [kbRows, llmRows] = await Promise.all([
    kbIds.length > 0
      ? supabase
          .from('knowledge_bases')
          .select('id, name, embedding_model_id, embedding_dim')
          .eq('workspace_id', workspaceId)
          .in('id', kbIds)
          .then((res) => res.data || [])
      : Promise.resolve([]),
    llmIds.length > 0
      ? supabase
          .from('llm_connections')
          .select('id, name, provider, model_id')
          .eq('workspace_id', workspaceId)
          .in('id', llmIds)
          .then((res) => res.data || [])
      : Promise.resolve([]),
  ]);

  const kbMap = new Map(kbRows.map((row) => [row.id, row]));
  const llmMap = new Map(llmRows.map((row) => [row.id, row]));

  return sessions.map((session) => {
    const kb = session.kb_id ? kbMap.get(session.kb_id) : null;
    const llm = session.llm_connection_id ? llmMap.get(session.llm_connection_id) : null;
    return {
      ...session,
      kb_name: kb?.name ?? null,
      kb_embedding_model_id: kb?.embedding_model_id ?? null,
      llm_connection_name: llm?.name ?? null,
      llm_provider: llm?.provider ?? null,
      llm_model_id: llm?.model_id ?? null,
    };
  });
}

// List workspace-scoped chat sessions for the authenticated user (strictly RLS-scoped via req.supabase)
router.get('/', requireAuth, requireWorkspaceRole(null), async (req, res) => {
  try {
    let query = req.supabase
      .from('chat_sessions')
      .select('id, workspace_id, kb_id, llm_connection_id, user_id, title, summary, created_at')
      .eq('workspace_id', req.workspaceId)
      .eq('user_id', req.user.id);

    if (req.query.kb_id) {
      const kbId = String(req.query.kb_id).trim();
      if (!isValidUuid(kbId)) {
        return res.status(400).json({ error: 'Invalid kb_id filter.', code: 'INVALID_KB_ID' });
      }
      query = query.eq('kb_id', kbId);
    }

    if (req.query.llm_connection_id) {
      const llmId = String(req.query.llm_connection_id).trim();
      if (!isValidUuid(llmId)) {
        return res
          .status(400)
          .json({ error: 'Invalid llm_connection_id filter.', code: 'INVALID_LLM_CONNECTION' });
      }
      query = query.eq('llm_connection_id', llmId);
    }

    const parsedLimit = Number.parseInt(String(req.query.limit ?? '100'), 10);
    const safeLimit =
      Number.isInteger(parsedLimit) && parsedLimit > 0 ? Math.min(200, parsedLimit) : 100;
    const parsedOffset = Number.parseInt(String(req.query.offset ?? '0'), 10);
    const safeOffset = Number.isInteger(parsedOffset) && parsedOffset >= 0 ? parsedOffset : 0;

    const { data, error } = await query
      .order('created_at', { ascending: false })
      .range(safeOffset, safeOffset + safeLimit - 1);
    if (error) throw error;

    const enriched = await enrichSessions(req.supabase, req.workspaceId, data || []);
    return res.json(enriched);
  } catch (err) {
    console.error('Error fetching sessions:', err);
    return res
      .status(500)
      .json({ error: 'Failed to fetch chat sessions', code: 'SESSION_FETCH_FAILED' });
  }
});

// Create a new workspace-scoped playground chat session (strictly RLS-scoped; fails closed)
router.post('/', requireAuth, requireWorkspaceRole(null), async (req, res) => {
  try {
    const rawTitle = typeof req.body?.title === 'string' ? req.body.title.trim() : '';
    const kbId = req.body?.kb_id ? String(req.body.kb_id).trim() : null;
    const llmConnectionId = req.body?.llm_connection_id
      ? String(req.body.llm_connection_id).trim()
      : null;

    if (kbId && !isValidUuid(kbId)) {
      return res.status(400).json({ error: 'kb_id must be a valid UUID.', code: 'INVALID_KB_ID' });
    }
    if (llmConnectionId && !isValidUuid(llmConnectionId)) {
      return res.status(400).json({
        error: 'llm_connection_id must be a valid UUID.',
        code: 'INVALID_LLM_CONNECTION',
      });
    }

    if (kbId) {
      const { data: kbRow, error: kbErr } = await req.supabase
        .from('knowledge_bases')
        .select('id')
        .eq('id', kbId)
        .eq('workspace_id', req.workspaceId)
        .single();
      if (kbErr || !kbRow) {
        return res
          .status(404)
          .json({ error: 'Knowledge Base not found in this workspace.', code: 'KB_NOT_FOUND' });
      }
    }

    if (llmConnectionId) {
      const { data: llmRow, error: llmErr } = await req.supabase
        .from('llm_connections')
        .select('id')
        .eq('id', llmConnectionId)
        .eq('workspace_id', req.workspaceId)
        .single();
      if (llmErr || !llmRow) {
        return res.status(404).json({
          error: 'LLM connection not found in this workspace.',
          code: 'LLM_CONNECTION_NOT_FOUND',
        });
      }
    }

    const insertData = {
      workspace_id: req.workspaceId,
      user_id: req.user.id,
      kb_id: kbId,
      llm_connection_id: llmConnectionId,
      title: rawTitle.slice(0, 140) || 'New Playground Chat',
    };

    const { data, error } = await req.supabase
      .from('chat_sessions')
      .insert(insertData)
      .select('id, workspace_id, kb_id, llm_connection_id, user_id, title, summary, created_at')
      .single();

    if (error) throw error;
    const [enriched] = await enrichSessions(req.supabase, req.workspaceId, [data]);
    return res.status(201).json(enriched);
  } catch (err) {
    console.error('Error creating session:', err);
    return res
      .status(500)
      .json({ error: 'Failed to create chat session', code: 'SESSION_CREATE_FAILED' });
  }
});

// Get a single workspace-scoped session
router.get('/:id', requireAuth, requireWorkspaceRole(null), async (req, res) => {
  try {
    const sessionId = String(req.params.id || '').trim();
    if (!isValidUuid(sessionId)) {
      return res.status(400).json({ error: 'Invalid session ID.', code: 'INVALID_SESSION_ID' });
    }

    const { data, error } = await req.supabase
      .from('chat_sessions')
      .select('id, workspace_id, kb_id, llm_connection_id, user_id, title, summary, created_at')
      .eq('id', sessionId)
      .eq('workspace_id', req.workspaceId)
      .eq('user_id', req.user.id)
      .single();

    if (error || !data) {
      return res.status(404).json({ error: 'Session not found', code: 'SESSION_NOT_FOUND' });
    }
    const [enriched] = await enrichSessions(req.supabase, req.workspaceId, [data]);
    return res.json(enriched);
  } catch (err) {
    console.error('Error fetching session:', err);
    return res
      .status(500)
      .json({ error: 'Failed to fetch session details', code: 'SESSION_FETCH_FAILED' });
  }
});

// Fetch all messages for a workspace-scoped session
router.get('/:id/messages', requireAuth, requireWorkspaceRole(null), async (req, res) => {
  try {
    const sessionId = String(req.params.id || '').trim();
    if (!isValidUuid(sessionId)) {
      return res.status(400).json({ error: 'Invalid session ID.', code: 'INVALID_SESSION_ID' });
    }

    const { data: session, error: sessionError } = await req.supabase
      .from('chat_sessions')
      .select('id, workspace_id, user_id')
      .eq('id', sessionId)
      .eq('workspace_id', req.workspaceId)
      .single();

    if (sessionError || !session || session.user_id !== req.user.id) {
      return res
        .status(403)
        .json({ error: 'Unauthorized or session not found', code: 'FORBIDDEN' });
    }

    const parsedLimit = Number.parseInt(String(req.query.limit ?? '500'), 10);
    const safeLimit =
      Number.isInteger(parsedLimit) && parsedLimit > 0 ? Math.min(1000, parsedLimit) : 500;
    const parsedOffset = Number.parseInt(String(req.query.offset ?? '0'), 10);
    const safeOffset = Number.isInteger(parsedOffset) && parsedOffset >= 0 ? parsedOffset : 0;

    const { data, error } = await req.supabase
      .from('chat_messages')
      .select('id, session_id, role, content, citations, rag_analytics, created_at')
      .eq('session_id', sessionId)
      .order('created_at', { ascending: true })
      .range(safeOffset, safeOffset + safeLimit - 1);

    if (error) throw error;
    return res.json(data || []);
  } catch (err) {
    console.error('Error fetching messages:', err);
    return res
      .status(500)
      .json({ error: 'Failed to fetch session messages', code: 'MESSAGES_FETCH_FAILED' });
  }
});

// Append a new message to a workspace-scoped session (strictly RLS-scoped; fails closed)
router.post('/:id/messages', requireAuth, requireWorkspaceRole(null), async (req, res) => {
  try {
    const sessionId = String(req.params.id || '').trim();
    if (!isValidUuid(sessionId)) {
      return res.status(400).json({ error: 'Invalid session ID.', code: 'INVALID_SESSION_ID' });
    }

    const { role, content, citations, rag_analytics } = req.body || {};
    if (role !== 'user' && role !== 'assistant') {
      return res
        .status(400)
        .json({ error: 'role must be "user" or "assistant".', code: 'INVALID_ROLE' });
    }
    if (typeof content !== 'string' || !content.trim()) {
      return res
        .status(400)
        .json({ error: 'Message content cannot be empty.', code: 'INVALID_CONTENT' });
    }

    const { data: session, error: sessionError } = await req.supabase
      .from('chat_sessions')
      .select('id, workspace_id, user_id')
      .eq('id', sessionId)
      .eq('workspace_id', req.workspaceId)
      .single();

    if (sessionError || !session || session.user_id !== req.user.id) {
      return res
        .status(403)
        .json({ error: 'Unauthorized or session not found', code: 'FORBIDDEN' });
    }

    // Prevent duplicate consecutive user messages from concurrent client/RAG writes
    if (role === 'user') {
      const trimmed = content.trim();
      const { data: latestMsgs } = await req.supabase
        .from('chat_messages')
        .select('id, session_id, role, content, citations, rag_analytics, created_at')
        .eq('session_id', sessionId)
        .order('created_at', { ascending: false })
        .limit(1);
      const latest = Array.isArray(latestMsgs) ? latestMsgs[0] : null;
      if (
        latest &&
        latest.role === 'user' &&
        String(latest.content || '').trim() === trimmed &&
        Date.now() - new Date(latest.created_at).getTime() < 15000
      ) {
        return res.status(200).json(latest);
      }
    }

    const messageData = {
      session_id: sessionId,
      role,
      content: content.trim(),
      citations: citations ?? null,
      rag_analytics: rag_analytics ?? null,
    };

    const { data, error } = await req.supabase
      .from('chat_messages')
      .insert(messageData)
      .select('id, session_id, role, content, citations, rag_analytics, created_at')
      .single();

    if (error) throw error;
    return res.status(201).json(data);
  } catch (err) {
    console.error('Error appending message:', err);
    return res.status(500).json({ error: 'Failed to save message', code: 'MESSAGE_SAVE_FAILED' });
  }
});

// Update / rename a workspace-scoped session (strictly RLS-scoped)
router.patch('/:id', requireAuth, requireWorkspaceRole(null), async (req, res) => {
  try {
    const sessionId = String(req.params.id || '').trim();
    if (!isValidUuid(sessionId)) {
      return res.status(400).json({ error: 'Invalid session ID.', code: 'INVALID_SESSION_ID' });
    }

    const body = req.body || {};
    const patch = {};

    if ('title' in body) {
      if (typeof body.title !== 'string' || !body.title.trim()) {
        return res.status(400).json({ error: 'Title cannot be empty', code: 'INVALID_TITLE' });
      }
      patch.title = body.title.trim().slice(0, 140);
    }

    if ('kb_id' in body) {
      if (body.kb_id === null || body.kb_id === '') {
        patch.kb_id = null;
      } else {
        const kbId = String(body.kb_id).trim();
        if (!isValidUuid(kbId)) {
          return res.status(400).json({ error: 'kb_id must be a valid UUID.', code: 'INVALID_KB_ID' });
        }
        patch.kb_id = kbId;
      }
    }

    if ('llm_connection_id' in body) {
      if (body.llm_connection_id === null || body.llm_connection_id === '') {
        patch.llm_connection_id = null;
      } else {
        const llmId = String(body.llm_connection_id).trim();
        if (!isValidUuid(llmId)) {
          return res.status(400).json({
            error: 'llm_connection_id must be a valid UUID.',
            code: 'INVALID_LLM_CONNECTION',
          });
        }
        patch.llm_connection_id = llmId;
      }
    }

    if (Object.keys(patch).length === 0) {
      return res.status(400).json({ error: 'No updatable fields provided.', code: 'EMPTY_UPDATE' });
    }

    const { data: session, error: sessionError } = await req.supabase
      .from('chat_sessions')
      .select('id, workspace_id, user_id')
      .eq('id', sessionId)
      .eq('workspace_id', req.workspaceId)
      .single();

    if (sessionError || !session || session.user_id !== req.user.id) {
      return res
        .status(403)
        .json({ error: 'Unauthorized or session not found', code: 'FORBIDDEN' });
    }

    const { data, error } = await req.supabase
      .from('chat_sessions')
      .update(patch)
      .eq('id', sessionId)
      .eq('workspace_id', req.workspaceId)
      .select('id, workspace_id, kb_id, llm_connection_id, user_id, title, summary, created_at')
      .single();

    if (error) throw error;
    const [enriched] = await enrichSessions(req.supabase, req.workspaceId, [data]);
    return res.json(enriched);
  } catch (err) {
    console.error('Error updating session:', err);
    return res
      .status(500)
      .json({ error: 'Failed to update session', code: 'SESSION_UPDATE_FAILED' });
  }
});

// Delete a workspace-scoped session (strictly RLS-scoped)
router.delete('/:id', requireAuth, requireWorkspaceRole(null), async (req, res) => {
  try {
    const sessionId = String(req.params.id || '').trim();
    if (!isValidUuid(sessionId)) {
      return res.status(400).json({ error: 'Invalid session ID.', code: 'INVALID_SESSION_ID' });
    }

    const { data: session, error: sessionError } = await req.supabase
      .from('chat_sessions')
      .select('id, workspace_id, user_id')
      .eq('id', sessionId)
      .eq('workspace_id', req.workspaceId)
      .single();

    if (sessionError || !session || session.user_id !== req.user.id) {
      return res
        .status(403)
        .json({ error: 'Unauthorized or session not found', code: 'FORBIDDEN' });
    }

    const { error } = await req.supabase
      .from('chat_sessions')
      .delete()
      .eq('id', sessionId)
      .eq('workspace_id', req.workspaceId);

    if (error) throw error;
    return res.status(200).json({ message: 'Session deleted successfully' });
  } catch (err) {
    console.error('Error deleting session:', err);
    return res
      .status(500)
      .json({ error: 'Failed to delete session', code: 'SESSION_DELETE_FAILED' });
  }
});

export default router;
