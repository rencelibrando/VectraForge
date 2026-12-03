import express from 'express';
import { requireAuth } from '../middleware/auth.js';

const router = express.Router();

// Get all chat sessions for the authenticated user (strictly RLS-scoped via req.supabase)
router.get('/', requireAuth, async (req, res) => {
  try {
    const userId = req.user.id;
    let query = req.supabase
      .from('chat_sessions')
      .select('*')
      .eq('user_id', userId);

    if (req.query.document_id) {
      query = query.eq('document_id', req.query.document_id);
    }
    if (req.query.session_type) {
      query = query.eq('session_type', req.query.session_type);
    }

    const { data, error } = await query.order('created_at', { ascending: false });

    if (error) throw error;
    res.json(data);
  } catch (err) {
    console.error('Error fetching sessions:', err);
    res.status(500).json({ error: 'Failed to fetch chat sessions', code: 'SESSION_FETCH_FAILED' });
  }
});

// Create a new chat session (strictly RLS-scoped; fails closed on policy error)
router.post('/', requireAuth, async (req, res) => {
  try {
    const userId = req.user.id;
    const { title, session_type, document_id } = req.body;

    const insertData = {
      user_id: userId,
      title: title || 'New Chat',
    };

    if (session_type) insertData.session_type = session_type;
    if (document_id) insertData.document_id = document_id;

    const { data, error } = await req.supabase
      .from('chat_sessions')
      .insert(insertData)
      .select()
      .single();

    if (error) throw error;
    res.status(201).json(data);
  } catch (err) {
    console.error('Error creating session:', err);
    res.status(500).json({ error: 'Failed to create chat session', code: 'SESSION_CREATE_FAILED' });
  }
});

// Get a single session
router.get('/:id', requireAuth, async (req, res) => {
  try {
    const sessionId = req.params.id;
    const { data, error } = await req.supabase
      .from('chat_sessions')
      .select('*')
      .eq('id', sessionId)
      .eq('user_id', req.user.id)
      .single();

    if (error) throw error;
    if (!data) return res.status(404).json({ error: 'Session not found', code: 'SESSION_NOT_FOUND' });
    res.json(data);
  } catch (err) {
    console.error('Error fetching session:', err);
    res.status(500).json({ error: 'Failed to fetch session details', code: 'SESSION_FETCH_FAILED' });
  }
});

// Fetch all messages for a specific session
router.get('/:id/messages', requireAuth, async (req, res) => {
  try {
    const sessionId = req.params.id;
    const { data: session, error: sessionError } = await req.supabase
      .from('chat_sessions')
      .select('user_id')
      .eq('id', sessionId)
      .single();

    if (sessionError || !session || session.user_id !== req.user.id) {
      return res.status(403).json({ error: 'Unauthorized or session not found', code: 'FORBIDDEN' });
    }

    const { data, error } = await req.supabase
      .from('chat_messages')
      .select('*')
      .eq('session_id', sessionId)
      .order('created_at', { ascending: true });

    if (error) throw error;
    res.json(data);
  } catch (err) {
    console.error('Error fetching messages:', err);
    res.status(500).json({ error: 'Failed to fetch session messages', code: 'MESSAGES_FETCH_FAILED' });
  }
});

// Append a new message to a session (strictly RLS-scoped; fails closed)
router.post('/:id/messages', requireAuth, async (req, res) => {
  try {
    const sessionId = req.params.id;
    const { role, content, citations, legal_analytics, rag_analytics } = req.body;

    const { data: session, error: sessionError } = await req.supabase
      .from('chat_sessions')
      .select('user_id')
      .eq('id', sessionId)
      .single();

    if (sessionError || !session || session.user_id !== req.user.id) {
      return res.status(403).json({ error: 'Unauthorized or session not found', code: 'FORBIDDEN' });
    }

    // Prevent duplicate consecutive user messages from concurrent client/RAG writes
    if (role === 'user' && typeof content === 'string' && content.trim()) {
      const trimmed = content.trim();
      const { data: latestMsgs } = await req.supabase
        .from('chat_messages')
        .select('*')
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
      content,
      citations,
      legal_analytics: rag_analytics || legal_analytics || null,
    };

    const { data, error } = await req.supabase
      .from('chat_messages')
      .insert(messageData)
      .select()
      .single();

    if (error) throw error;
    res.status(201).json(data);
  } catch (err) {
    console.error('Error appending message:', err);
    res.status(500).json({ error: 'Failed to save message', code: 'MESSAGE_SAVE_FAILED' });
  }
});

// Update / rename a session (strictly RLS-scoped)
router.patch('/:id', requireAuth, async (req, res) => {
  try {
    const sessionId = req.params.id;
    const { title } = req.body;

    if (!title || !title.trim()) {
      return res.status(400).json({ error: 'Title cannot be empty', code: 'INVALID_TITLE' });
    }

    const { data: session, error: sessionError } = await req.supabase
      .from('chat_sessions')
      .select('user_id')
      .eq('id', sessionId)
      .single();

    if (sessionError || !session || session.user_id !== req.user.id) {
      return res.status(403).json({ error: 'Unauthorized or session not found', code: 'FORBIDDEN' });
    }

    const { data, error } = await req.supabase
      .from('chat_sessions')
      .update({ title: title.trim() })
      .eq('id', sessionId)
      .select()
      .single();

    if (error) throw error;
    res.json(data);
  } catch (err) {
    console.error('Error updating session:', err);
    res.status(500).json({ error: 'Failed to update session title', code: 'SESSION_UPDATE_FAILED' });
  }
});

// Delete a session (strictly RLS-scoped)
router.delete('/:id', requireAuth, async (req, res) => {
  try {
    const sessionId = req.params.id;

    const { data: session, error: sessionError } = await req.supabase
      .from('chat_sessions')
      .select('user_id')
      .eq('id', sessionId)
      .single();

    if (sessionError || !session || session.user_id !== req.user.id) {
      return res.status(403).json({ error: 'Unauthorized or session not found', code: 'FORBIDDEN' });
    }

    const { error } = await req.supabase
      .from('chat_sessions')
      .delete()
      .eq('id', sessionId);

    if (error) throw error;
    res.status(200).json({ message: 'Session deleted successfully' });
  } catch (err) {
    console.error('Error deleting session:', err);
    res.status(500).json({ error: 'Failed to delete session', code: 'SESSION_DELETE_FAILED' });
  }
});

export default router;
