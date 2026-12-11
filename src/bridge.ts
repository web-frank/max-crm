import type { MaxBotClient } from './max.js';
import type { BridgeStore } from './store.js';
import type { CrmAdapter, MaxIncomingEvent } from './types.js';

export interface BridgeOptions {
  store: BridgeStore;
  crm: CrmAdapter;
  max: MaxBotClient;
  maxRetries?: number;
  baseBackoffMs?: number;
  sleep?: (ms: number) => Promise<void>;
}

function defaultSleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * Unified serial queue with event-ID idempotency and exponential retry backoff.
 */
export class MaxCrmBridge {
  private readonly store: BridgeStore;
  private readonly crm: CrmAdapter;
  private readonly max: MaxBotClient;
  private readonly maxRetries: number;
  private readonly baseBackoffMs: number;
  private readonly sleep: (ms: number) => Promise<void>;
  private pendingPayloads = new Map<string, string>();
  private queue: Promise<void> = Promise.resolve();

  constructor(opts: BridgeOptions) {
    this.store = opts.store;
    this.crm = opts.crm;
    this.max = opts.max;
    this.maxRetries = opts.maxRetries ?? 3;
    this.baseBackoffMs = opts.baseBackoffMs ?? 300;
    this.sleep = opts.sleep ?? defaultSleep;
  }

  private async withRetry<T>(fn: () => Promise<T>): Promise<T> {
    let lastErr: unknown;
    for (let attempt = 0; attempt <= this.maxRetries; attempt += 1) {
      try {
        return await fn();
      } catch (err) {
        lastErr = err;
        if (attempt < this.maxRetries) {
          await this.sleep(this.baseBackoffMs * Math.pow(2, attempt));
        }
      }
    }
    throw lastErr;
  }

  enqueue(event: MaxIncomingEvent): Promise<{ status: 'processed' | 'duplicate' }> {
    const task = this.queue.then(() => this.handleEvent(event));
    this.queue = task.then(
      () => undefined,
      () => undefined,
    );
    return task;
  }

  private async handleEvent(event: MaxIncomingEvent): Promise<{ status: 'processed' | 'duplicate' }> {
    if (this.store.hasProcessed(event.eventId)) {
      return { status: 'duplicate' };
    }

    if (event.type === 'bot_started') {
      if (event.payload) {
        this.pendingPayloads.set(event.user.userId, event.payload);
      }
      const existing = this.store.getContact(event.user.userId);
      if (existing && event.payload) {
        this.store.upsertContact({
          ...existing,
          payload: event.payload,
          updatedAt: new Date().toISOString(),
        });
      }
      this.store.markProcessed(event.eventId);
      return { status: 'processed' };
    }

    const text = event.text?.trim() || '(пустое сообщение)';
    const existing = this.store.getContact(event.user.userId);
    const nowIso = new Date().toISOString();

    if (!existing) {
      const payload = event.payload ?? this.pendingPayloads.get(event.user.userId);
      const created = await this.withRetry(() =>
        this.crm.createLeadOrDeal({
          user: event.user,
          firstMessage: text,
          payload,
        }),
      );
      this.pendingPayloads.delete(event.user.userId);

      this.store.upsertContact({
        maxUserId: event.user.userId,
        chatId: event.chatId,
        displayName: event.user.name || event.user.username || `MAX #${event.user.userId}`,
        username: event.user.username,
        payload,
        crmAdapter: this.crm.name,
        crmEntityId: created.entityId,
        crmContactId: created.contactId,
        createdAt: nowIso,
        updatedAt: nowIso,
      });
    } else {
      await this.withRetry(() => this.crm.addTimelineMessage(existing.crmEntityId, text, 'in'));
      this.store.upsertContact({
        ...existing,
        chatId: event.chatId,
        updatedAt: nowIso,
      });
    }

    this.store.appendMessage({
      id: event.eventId,
      maxUserId: event.user.userId,
      direction: 'in',
      text,
      timestamp: nowIso,
    });
    this.store.markProcessed(event.eventId);
    return { status: 'processed' };
  }

  /**
   * Sends a manager reply back to the MAX chat and records it in CRM timeline + local log.
   */
  async replyToContact(opts: { maxUserId?: string; crmEntityId?: string; text: string }): Promise<void> {
    const contact = opts.maxUserId
      ? this.store.getContact(opts.maxUserId)
      : opts.crmEntityId
        ? this.store.findContactByEntityId(opts.crmEntityId)
        : undefined;

    if (!contact) {
      throw new Error('Contact not found for reply');
    }

    await this.withRetry(() => this.max.sendMessage(contact.chatId, opts.text));
    await this.withRetry(() => this.crm.addTimelineMessage(contact.crmEntityId, opts.text, 'out'));
    this.store.appendMessage({
      id: `out:${Date.now()}`,
      maxUserId: contact.maxUserId,
      direction: 'out',
      text: opts.text,
      timestamp: new Date().toISOString(),
    });
  }
}
