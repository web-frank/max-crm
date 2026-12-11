import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import type { CrmAdapter, CrmCreateResult, MaxUserProfile } from '../types.js';

export interface AmoTokenState {
  accessToken: string;
  refreshToken: string;
  expiresAt: number; // unix ms
}

export interface AmoCrmConfig {
  subdomain: string;
  clientId: string;
  clientSecret: string;
  redirectUri: string;
  tokenFile: string;
  fetch?: typeof globalThis.fetch;
}

/**
 * amoCRM Stage 1 adapter (OAuth2 with automatic refresh, tokens persisted with mode 0600):
 * - Creates contact (/api/v4/contacts) + lead (/api/v4/leads)
 * - Logs each message as a common note (/api/v4/leads/{id}/notes)
 */
export class AmoCrmAdapter implements CrmAdapter {
  readonly name = 'amocrm' as const;
  private readonly baseUrl: string;
  private readonly config: AmoCrmConfig;
  private readonly fetchImpl: typeof globalThis.fetch;
  private tokens: AmoTokenState;

  constructor(config: AmoCrmConfig) {
    this.config = config;
    this.baseUrl = `https://${config.subdomain}.amocrm.ru`;
    this.fetchImpl = config.fetch ?? globalThis.fetch;
    this.tokens = this.loadTokens();
  }

  private loadTokens(): AmoTokenState {
    if (!existsSync(this.config.tokenFile)) {
      throw new Error(`amoCRM token file not found: ${this.config.tokenFile}`);
    }
    return JSON.parse(readFileSync(this.config.tokenFile, 'utf8')) as AmoTokenState;
  }

  private saveTokens(state: AmoTokenState): void {
    mkdirSync(dirname(this.config.tokenFile), { recursive: true });
    writeFileSync(this.config.tokenFile, JSON.stringify(state, null, 2), { encoding: 'utf8', mode: 0o600 });
    try {
      chmodSync(this.config.tokenFile, 0o600);
    } catch {
      // ignore on platforms without POSIX chmod
    }
    this.tokens = state;
  }

  private async ensureAccessToken(): Promise<string> {
    if (Date.now() < this.tokens.expiresAt - 60_000) {
      return this.tokens.accessToken;
    }
    const res = await this.fetchImpl(`${this.baseUrl}/oauth2/access_token`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        client_id: this.config.clientId,
        client_secret: this.config.clientSecret,
        grant_type: 'refresh_token',
        refresh_token: this.tokens.refreshToken,
        redirect_uri: this.config.redirectUri,
      }),
    });
    if (!res.ok) {
      throw new Error(`amoCRM token refresh failed with HTTP ${res.status}`);
    }
    const json = (await res.json()) as {
      access_token: string;
      refresh_token: string;
      expires_in: number;
    };
    this.saveTokens({
      accessToken: json.access_token,
      refreshToken: json.refresh_token,
      expiresAt: Date.now() + json.expires_in * 1000,
    });
    return this.tokens.accessToken;
  }

  private async apiPost<T>(path: string, body: unknown): Promise<T> {
    const token = await this.ensureAccessToken();
    const res = await this.fetchImpl(`${this.baseUrl}${path}`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(body),
    });
    if (!res.ok) {
      throw new Error(`amoCRM POST ${path} failed with HTTP ${res.status}`);
    }
    return (await res.json()) as T;
  }

  async createLeadOrDeal(input: {
    user: MaxUserProfile;
    firstMessage: string;
    payload?: string;
  }): Promise<CrmCreateResult> {
    const displayName = input.user.name || input.user.username || `MAX #${input.user.userId}`;
    const contactRes = await this.apiPost<{ _embedded?: { contacts?: Array<{ id: number }> } }>(
      '/api/v4/contacts',
      [{ name: displayName }],
    );
    const contactId = contactRes._embedded?.contacts?.[0]?.id;
    if (!contactId) {
      throw new Error('amoCRM did not return created contact id');
    }

    const leadRes = await this.apiPost<{ _embedded?: { leads?: Array<{ id: number }> } }>(
      '/api/v4/leads',
      [
        {
          name: input.payload ? `MAX: ${displayName} (${input.payload})` : `MAX: ${displayName}`,
          _embedded: { contacts: [{ id: contactId }] },
        },
      ],
    );
    const leadId = leadRes._embedded?.leads?.[0]?.id;
    if (!leadId) {
      throw new Error('amoCRM did not return created lead id');
    }

    await this.addTimelineMessage(String(leadId), input.firstMessage, 'in');
    return { entityId: String(leadId), contactId: String(contactId) };
  }

  async addTimelineMessage(entityId: string, text: string, direction: 'in' | 'out'): Promise<void> {
    const prefix = direction === 'in' ? '[MAX Клиент]' : '[MAX Менеджер]';
    await this.apiPost(`/api/v4/leads/${encodeURIComponent(entityId)}/notes`, [
      {
        note_type: 'common',
        params: { text: `${prefix} ${text}` },
      },
    ]);
  }
}
