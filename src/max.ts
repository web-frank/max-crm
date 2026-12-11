import type { MaxIncomingEvent } from './types.js';

export const MAX_API_URL = 'https://platform-api2.max.ru';

// UNVERIFIED: confirm exact allowed character set and max length (assumed 128 chars, [A-Za-z0-9_-])
// for deep-link ?start=<payload> in live dev.max.ru documentation.
const MAX_PAYLOAD_LEN = 128;

export function sanitizeStartPayload(raw: string | undefined): string | undefined {
  if (!raw) return undefined;
  const cleaned = raw.trim().replace(/[^A-Za-z0-9_.:=-]/g, '').slice(0, MAX_PAYLOAD_LEN);
  return cleaned.length > 0 ? cleaned : undefined;
}

export interface RawMaxUpdate {
  update_type?: string;
  timestamp?: number;
  chat_id?: number | string;
  payload?: string;
  user?: { user_id?: number | string; name?: string; username?: string };
  message?: {
    recipient?: { chat_id?: number | string; user_id?: number | string };
    sender?: { user_id?: number | string; name?: string; username?: string };
    body?: { mid?: string; text?: string };
  };
}

export function normalizeMaxUpdate(raw: RawMaxUpdate): MaxIncomingEvent | null {
  if (raw.update_type === 'bot_started') {
    const userId = raw.user?.user_id !== undefined ? String(raw.user.user_id) : '';
    const chatId = raw.chat_id !== undefined ? String(raw.chat_id) : userId;
    if (!userId || !chatId) return null;
    const ts = raw.timestamp ?? Date.now();
    return {
      eventId: `bot_started:${userId}:${ts}`,
      type: 'bot_started',
      timestamp: ts,
      chatId,
      user: {
        userId,
        name: raw.user?.name,
        username: raw.user?.username,
      },
      payload: sanitizeStartPayload(raw.payload),
    };
  }

  if (raw.update_type === 'message_created') {
    const userId = raw.message?.sender?.user_id !== undefined ? String(raw.message.sender.user_id) : '';
    const chatId =
      raw.message?.recipient?.chat_id !== undefined
        ? String(raw.message.recipient.chat_id)
        : raw.chat_id !== undefined
          ? String(raw.chat_id)
          : userId;
    const text = raw.message?.body?.text ?? '';
    const mid = raw.message?.body?.mid ?? `${raw.timestamp ?? Date.now()}`;
    if (!userId || !chatId) return null;
    return {
      eventId: `msg:${mid}`,
      type: 'message_created',
      timestamp: raw.timestamp ?? Date.now(),
      chatId,
      user: {
        userId,
        name: raw.message?.sender?.name,
        username: raw.message?.sender?.username,
      },
      text,
    };
  }

  return null;
}

export class MaxBotClient {
  private readonly token: string;
  private readonly baseUrl: string;
  private readonly fetchImpl: typeof globalThis.fetch;

  constructor(opts: { token: string; baseUrl?: string; fetch?: typeof globalThis.fetch }) {
    this.token = opts.token;
    this.baseUrl = (opts.baseUrl ?? MAX_API_URL).replace(/\/+$/, '');
    this.fetchImpl = opts.fetch ?? globalThis.fetch;
  }

  async sendMessage(chatId: string, text: string): Promise<void> {
    const res = await this.fetchImpl(
      `${this.baseUrl}/messages?chat_id=${encodeURIComponent(chatId)}`,
      {
        method: 'POST',
        headers: {
          Authorization: this.token,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ text }),
      },
    );
    if (!res.ok) {
      throw new Error(`MAX sendMessage failed with HTTP ${res.status}`);
    }
  }

  async getUpdates(marker?: number, timeoutSec = 25): Promise<{ updates: RawMaxUpdate[]; marker?: number }> {
    const params = new URLSearchParams({ timeout: String(timeoutSec), limit: '50' });
    if (marker !== undefined) params.set('marker', String(marker));
    const res = await this.fetchImpl(`${this.baseUrl}/updates?${params.toString()}`, {
      headers: { Authorization: this.token },
    });
    if (!res.ok) {
      throw new Error(`MAX getUpdates failed with HTTP ${res.status}`);
    }
    const data = (await res.json()) as { updates?: RawMaxUpdate[]; marker?: number };
    return { updates: data.updates ?? [], marker: data.marker };
  }
}
