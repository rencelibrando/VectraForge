/**
 * Open/Closed outbound notification channel adapter registry.
 * Formats workspace events for Generic Webhooks, Slack, Microsoft Teams, Discord, and Email.
 */

const CHANNEL_ADAPTERS = new Map();

export function registerChannelAdapter(channelType, formatter) {
  CHANNEL_ADAPTERS.set(String(channelType).trim().toLowerCase(), formatter);
}

export function listChannelAdapters() {
  return Array.from(CHANNEL_ADAPTERS.keys());
}

export function formatChannelPayload(channelType, event) {
  const key = String(channelType || 'webhook').trim().toLowerCase();
  const formatter = CHANNEL_ADAPTERS.get(key);
  if (!formatter) {
    const err = new Error(`Unsupported notification channel '${channelType}'.`);
    err.status = 400;
    err.code = 'UNSUPPORTED_CHANNEL';
    throw err;
  }
  return formatter(event);
}

registerChannelAdapter('webhook', (event) => ({
  id: event.eventId,
  event: event.eventType,
  timestamp: event.timestamp || new Date().toISOString(),
  workspace_id: event.workspaceId || null,
  workspace_name: event.workspaceName || null,
  title: event.title || event.eventType,
  summary: event.summary || '',
  data: event.data || {},
}));

registerChannelAdapter('slack', (event) => ({
  text: `[VectraForge] ${event.title || event.eventType}: ${event.summary || ''}`.trim(),
  blocks: [
    {
      type: 'header',
      text: {
        type: 'plain_text',
        text: `VectraForge: ${String(event.title || event.eventType).slice(0, 120)}`,
      },
    },
    {
      type: 'section',
      text: {
        type: 'mrkdwn',
        text: `*Workspace:* ${event.workspaceName || event.workspaceId || 'Workspace'}\n*Event:* \`${event.eventType}\`\n${event.summary || ''}`,
      },
    },
  ],
}));

registerChannelAdapter('teams', (event) => ({
  '@type': 'MessageCard',
  '@context': 'https://schema.org/extensions',
  summary: `[VectraForge] ${event.title || event.eventType}`,
  title: `VectraForge: ${event.title || event.eventType}`,
  text: `${event.summary || ''}\n\nWorkspace: ${event.workspaceName || event.workspaceId || 'Workspace'} | Event: ${event.eventType}`,
}));

registerChannelAdapter('discord', (event) => ({
  content: `**VectraForge Alert** — \`${event.eventType}\``,
  embeds: [
    {
      title: String(event.title || event.eventType).slice(0, 200),
      description: String(event.summary || 'Workspace event notification.').slice(0, 1500),
      timestamp: event.timestamp || new Date().toISOString(),
      fields: [
        {
          name: 'Workspace',
          value: String(event.workspaceName || event.workspaceId || 'Workspace').slice(0, 120),
          inline: true,
        },
        {
          name: 'Event',
          value: String(event.eventType),
          inline: true,
        },
      ],
    },
  ],
}));

registerChannelAdapter('email', (event) => ({
  subject: `[VectraForge] ${event.title || event.eventType}`,
  body_text: [
    `Workspace: ${event.workspaceName || event.workspaceId || 'Workspace'}`,
    `Event: ${event.eventType}`,
    `Summary: ${event.summary || ''}`,
    `Timestamp: ${event.timestamp || new Date().toISOString()}`,
  ].join('\n'),
  data: event.data || {},
}));
