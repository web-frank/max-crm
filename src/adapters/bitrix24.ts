import type { CrmAdapter, CrmCreateResult, MaxUserProfile } from '../types.js';

export interface Bitrix24Config {
  webhookUrl: string;
  fetch?: typeof globalThis.fetch;
}

/**
 * Bitrix24 Stage 1 adapter using an incoming REST webhook (no OAuth app required):
 * - First message creates a lead via `crm.lead.add`
 * - Subsequent messages append comments via `crm.timeline.comment.add`
 */
export class Bitrix24Adapter implements CrmAdapter {
  readonly name = 'bitrix24' as const;
  private readonly webhookUrl: string;
  private readonly fetchImpl: typeof globalThis.fetch;

  constructor(config: Bitrix24Config) {
    if (!config.webhookUrl) {
      throw new Error('BITRIX_WEBHOOK_URL is required for Bitrix24Adapter');
    }
    this.webhookUrl = config.webhookUrl.replace(/\/+$/, '');
    this.fetchImpl = config.fetch ?? globalThis.fetch;
  }

  private async call<T>(method: string, body: Record<string, unknown>): Promise<T> {
    const res = await this.fetchImpl(`${this.webhookUrl}/${method}.json`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
    if (!res.ok) {
      throw new Error(`Bitrix24 ${method} failed with HTTP ${res.status}`);
    }
    const json = (await res.json()) as { result?: T; error?: string; error_description?: string };
    if (json.error) {
      throw new Error(`Bitrix24 ${method} error: ${json.error} (${json.error_description ?? ''})`);
    }
    return json.result as T;
  }

  async createLeadOrDeal(input: {
    user: MaxUserProfile;
    firstMessage: string;
    payload?: string;
  }): Promise<CrmCreateResult> {
    const displayName = input.user.name || input.user.username || `MAX #${input.user.userId}`;
    const fields: Record<string, unknown> = {
      TITLE: `MAX: ${displayName}`,
      NAME: displayName,
      COMMENTS: input.firstMessage,
      SOURCE_ID: 'WEB',
      SOURCE_DESCRIPTION: input.payload ? `MAX bot start=${input.payload}` : 'MAX bot',
    };
    if (input.payload) {
      fields.UTM_SOURCE = 'max_bot';
      fields.UTM_CONTENT = input.payload;
    }

    const leadId = await this.call<number | string>('crm.lead.add', { fields });
    return { entityId: String(leadId) };
  }

  async addTimelineMessage(entityId: string, text: string, direction: 'in' | 'out'): Promise<void> {
    const prefix = direction === 'in' ? '[MAX Клиент]' : '[MAX Менеджер]';
    await this.call('crm.timeline.comment.add', {
      fields: {
        ENTITY_ID: Number(entityId),
        ENTITY_TYPE: 'lead',
        COMMENT: `${prefix} ${text}`,
      },
    });
  }
}
