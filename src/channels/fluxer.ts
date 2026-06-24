import { registerChannelAdapter } from './channel-registry.js';
import type { ChannelAdapter, ChannelSetup, OutboundMessage } from './adapter.js';
import {
  createMessagingGroup,
  createMessagingGroupAgent,
  getMessagingGroupAgentByPair,
  getMessagingGroupByPlatform,
  updateMessagingGroupAgent,
} from '../db/messaging-groups.js';
import { recordManagedError, updateManagedStatus } from '../managed/status.js';

type FluxerGatewayPayload = {
  op?: number | string;
  s?: number | string | null;
  t?: string | null;
  d?: unknown;
};

type FluxerMessage = {
  id: string;
  channel_id: string;
  content?: string | null;
  author_id?: string | null;
  author?: { id?: string | null; username?: string | null; global_name?: string | null; name?: string | null } | null;
  mentions?: Array<string | { id?: string | null }> | null;
  guild_id?: string | null;
  community_id?: string | null;
  timestamp?: string;
  created_at?: string;
};

const OPCODES = {
  DISPATCH: 0,
  HEARTBEAT: 1,
  IDENTIFY: 2,
  RESUME: 6,
  RECONNECT: 7,
  INVALID_SESSION: 9,
  HELLO: 10,
  HEARTBEAT_ACK: 11,
} as const;

function env(name: string): string {
  return process.env[name]?.trim() ?? '';
}

function botGatewayToken(token: string): string {
  return token.startsWith('Bot ') ? token : `Bot ${token}`;
}

function apiBaseUrl(): string {
  const explicit = env('FLUXER_API_BASE_URL');
  if (explicit) return explicit.replace(/\/+$/u, '');
  const base = env('FLUXER_BASE_URL').replace(/\/+$/u, '');
  if (base.endsWith('/api/v1')) return base;
  if (base.endsWith('/api')) return `${base}/v1`;
  return `${base}/api/v1`;
}

function gatewayUrl(value: string): string {
  const url = new URL(value);
  url.searchParams.set('v', '1');
  url.searchParams.set('encoding', 'json');
  return url.toString();
}

function payloadOp(payload: FluxerGatewayPayload): number | string | undefined {
  if (typeof payload.op === 'number' || typeof payload.op === 'string') return payload.op;
  return undefined;
}

function isOp(payload: FluxerGatewayPayload, name: keyof typeof OPCODES): boolean {
  const op = payloadOp(payload);
  return op === OPCODES[name] || op === name;
}

function payloadData(payload: FluxerGatewayPayload): Record<string, unknown> {
  return payload.d && typeof payload.d === 'object' ? (payload.d as Record<string, unknown>) : {};
}

function messageAuthorId(message: FluxerMessage): string {
  return message.author_id ?? message.author?.id ?? '';
}

function messageSenderName(message: FluxerMessage): string {
  return (
    message.author?.global_name ??
    message.author?.username ??
    message.author?.name ??
    messageAuthorId(message) ??
    'Unknown'
  );
}

function mentionsBot(message: FluxerMessage, botUserId: string): boolean {
  if (!botUserId) return false;
  if (message.content?.includes(`<@${botUserId}>`)) return true;
  return (message.mentions ?? []).some((mention) =>
    typeof mention === 'string' ? mention === botUserId : mention?.id === botUserId,
  );
}

function textFromOutbound(message: OutboundMessage): string {
  const content = message.content;
  if (content && typeof content === 'object' && 'text' in content) {
    const text = (content as { text?: unknown }).text;
    return typeof text === 'string' ? text : '';
  }
  return typeof content === 'string' ? content : '';
}

function id(prefix: string): string {
  return `${prefix}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
}

function managedAgentGroupId(): string {
  const explicit = env('NANOCLAW_MANAGED_AGENT_GROUP_ID');
  return explicit || `ag-fluxer-${env('FLUXER_APPLICATION_ID')}`;
}

function ensureChannelWiring(message: FluxerMessage): void {
  const agentGroupId = managedAgentGroupId();
  if (!agentGroupId || agentGroupId === 'ag-fluxer-') return;
  const platformId = `fluxer:${message.channel_id}`;
  const now = new Date().toISOString();
  let mg = getMessagingGroupByPlatform('fluxer', platformId, 'fluxer');
  if (!mg) {
    createMessagingGroup({
      id: id('mg-fluxer'),
      channel_type: 'fluxer',
      platform_id: platformId,
      instance: 'fluxer',
      name: message.channel_id,
      is_group: 1,
      unknown_sender_policy: 'public',
      denied_at: null,
      created_at: now,
    });
    mg = getMessagingGroupByPlatform('fluxer', platformId, 'fluxer');
  }
  if (!mg) return;
  const existingAgent = getMessagingGroupAgentByPair(mg.id, agentGroupId);
  if (existingAgent) {
    if (existingAgent.ignored_message_policy !== 'accumulate') {
      updateMessagingGroupAgent(existingAgent.id, { ignored_message_policy: 'accumulate' });
    }
    return;
  }
  createMessagingGroupAgent({
    id: id('mga'),
    messaging_group_id: mg.id,
    agent_group_id: agentGroupId,
    engage_mode: 'mention',
    engage_pattern: null,
    sender_scope: 'all',
    ignored_message_policy: 'accumulate',
    session_mode: 'shared',
    priority: 0,
    created_at: now,
  });
}

class FluxerAdapter implements ChannelAdapter {
  name = 'fluxer';
  channelType = 'fluxer';
  instance = env('FLUXER_INSTANCE_ID') || 'fluxer';
  supportsThreads = false;

  private setupConfig: ChannelSetup | null = null;
  private connected = false;
  private socket: WebSocket | null = null;
  private heartbeat: NodeJS.Timeout | null = null;
  private reconnect: NodeJS.Timeout | null = null;
  private seq: number | null = null;
  private sessionId: string | null = null;
  private botUserId = env('FLUXER_BOT_USER_ID');

  async setup(config: ChannelSetup): Promise<void> {
    this.setupConfig = config;
    await this.connect();
  }

  async teardown(): Promise<void> {
    this.connected = false;
    if (this.heartbeat) clearInterval(this.heartbeat);
    if (this.reconnect) clearTimeout(this.reconnect);
    this.socket?.close();
  }

  isConnected(): boolean {
    return this.connected;
  }

  async deliver(platformId: string, _threadId: string | null, message: OutboundMessage): Promise<string | undefined> {
    const text = textFromOutbound(message).trim();
    if (!text) return undefined;
    const channelId = platformId.startsWith('fluxer:') ? platformId.slice('fluxer:'.length) : platformId;
    const response = await fetch(`${apiBaseUrl()}/channels/${encodeURIComponent(channelId)}/messages`, {
      method: 'POST',
      headers: {
        authorization: botGatewayToken(env('FLUXER_BOT_TOKEN')),
        'content-type': 'application/json',
      },
      body: JSON.stringify({ content: text }),
    });
    if (!response.ok) {
      const error = new Error(`Fluxer message delivery failed: HTTP ${response.status}`);
      recordManagedError(error);
      throw error;
    }
    const body = (await response.json()) as { id?: unknown };
    updateManagedStatus({ last_outbound_at: new Date().toISOString(), last_error: '' });
    return typeof body.id === 'string' ? body.id : undefined;
  }

  private async connect(): Promise<void> {
    const token = env('FLUXER_BOT_TOKEN');
    const base = env('FLUXER_BASE_URL');
    if (!token || !base) throw new Error('FLUXER_BOT_TOKEN and FLUXER_BASE_URL are required');

    const response = await fetch(`${apiBaseUrl()}/gateway/bot`, {
      headers: { authorization: botGatewayToken(token) },
    });
    if (!response.ok) throw new Error(`Fluxer gateway discovery failed: HTTP ${response.status}`);
    const body = (await response.json()) as { url?: string; gateway_url?: string };
    const url = body.url ?? body.gateway_url;
    if (!url) throw new Error('Fluxer gateway URL missing');

    this.openSocket(gatewayUrl(url));
  }

  private openSocket(url: string): void {
    this.socket = new WebSocket(url);
    this.socket.addEventListener('open', () => {
      this.connected = true;
      updateManagedStatus({
        gateway_connected: true,
        last_gateway_connected_at: new Date().toISOString(),
        last_error: '',
      });
    });
    this.socket.addEventListener('message', (event) => {
      void this.handleGatewayMessage(String(event.data)).catch((error) => {
        recordManagedError(error);
        console.warn('[fluxer-adapter] gateway message failed', error instanceof Error ? error.message : String(error));
      });
    });
    this.socket.addEventListener('close', () => this.scheduleReconnect());
    this.socket.addEventListener('error', () => this.scheduleReconnect());
  }

  private scheduleReconnect(): void {
    this.connected = false;
    updateManagedStatus({
      gateway_connected: false,
      last_gateway_disconnected_at: new Date().toISOString(),
    });
    if (this.heartbeat) clearInterval(this.heartbeat);
    if (this.reconnect) return;
    this.reconnect = setTimeout(() => {
      this.reconnect = null;
      void this.connect().catch((error) => {
        recordManagedError(error);
        console.warn('[fluxer-adapter] reconnect failed', error instanceof Error ? error.message : String(error));
        this.scheduleReconnect();
      });
    }, 5000);
  }

  private send(payload: unknown): void {
    this.socket?.send(JSON.stringify(payload));
  }

  private identify(): void {
    this.send({
      op: this.sessionId && this.seq != null ? OPCODES.RESUME : OPCODES.IDENTIFY,
      d:
        this.sessionId && this.seq != null
          ? { token: botGatewayToken(env('FLUXER_BOT_TOKEN')), session_id: this.sessionId, seq: this.seq }
          : {
              token: botGatewayToken(env('FLUXER_BOT_TOKEN')),
              intents: (1 << 0) | (1 << 9) | (1 << 12),
              properties: { os: process.platform, browser: 'nanoclaw', device: 'nanoclaw' },
              presence: { status: 'online', since: null, activities: [], afk: false },
            },
    });
  }

  private async handleGatewayMessage(raw: string): Promise<void> {
    const payload = JSON.parse(raw) as FluxerGatewayPayload;
    const seq = payload.s;
    if (typeof seq === 'number') this.seq = seq;
    else if (typeof seq === 'string' && /^\d+$/u.test(seq)) this.seq = Number(seq);

    if (isOp(payload, 'HELLO')) {
      const interval = Number(payloadData(payload).heartbeat_interval) || 45000;
      if (this.heartbeat) clearInterval(this.heartbeat);
      this.heartbeat = setInterval(() => this.send({ op: OPCODES.HEARTBEAT, d: this.seq }), interval);
      this.identify();
      return;
    }
    if (isOp(payload, 'HEARTBEAT')) {
      this.send({ op: OPCODES.HEARTBEAT, d: this.seq });
      return;
    }
    if (isOp(payload, 'RECONNECT') || isOp(payload, 'INVALID_SESSION')) {
      this.sessionId = null;
      this.seq = null;
      this.socket?.close();
      return;
    }
    if (!isOp(payload, 'DISPATCH')) return;
    if (payload.t === 'READY') {
      const data = payloadData(payload);
      this.sessionId = typeof data.session_id === 'string' ? data.session_id : this.sessionId;
      const user = data.user && typeof data.user === 'object' ? (data.user as { id?: unknown }) : null;
      if (typeof user?.id === 'string') this.botUserId = user.id;
      updateManagedStatus({
        gateway_connected: true,
        last_gateway_connected_at: new Date().toISOString(),
        last_error: '',
      });
      return;
    }
    if (payload.t === 'MESSAGE_CREATE') {
      await this.handleMessage(payload.d as FluxerMessage);
    }
  }

  private async handleMessage(message: FluxerMessage): Promise<void> {
    if (!this.setupConfig) return;
    const content = (message.content ?? '').trim();
    if (!content) return;
    if (messageAuthorId(message) === this.botUserId) return;
    const isGroup = Boolean(message.guild_id ?? message.community_id);
    const isMention = !isGroup || mentionsBot(message, this.botUserId);
    if (isMention) ensureChannelWiring(message);
    updateManagedStatus({ last_inbound_at: new Date().toISOString(), last_error: '' });
    this.setupConfig.onInbound(`fluxer:${message.channel_id}`, null, {
      id: message.id,
      kind: 'chat',
      content: {
        text: content,
        sender: messageSenderName(message),
        senderId: messageAuthorId(message) ? `fluxer:${messageAuthorId(message)}` : undefined,
      },
      timestamp: message.timestamp ?? message.created_at ?? new Date().toISOString(),
      isMention,
      isGroup,
    });
  }
}

registerChannelAdapter('fluxer', {
  factory() {
    return env('FLUXER_BOT_TOKEN') && env('FLUXER_BASE_URL') ? new FluxerAdapter() : null;
  },
});
