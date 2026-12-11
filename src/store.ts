import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import type { ContactRecord, MessageLogRecord } from './types.js';

interface StoreSchema {
  processedEvents: Record<string, string>; // eventId -> ISO timestamp
  contacts: Record<string, ContactRecord>; // maxUserId -> ContactRecord
  messages: MessageLogRecord[];
}

/**
 * Pure-JS atomic JSON store (no native SQLite compilation required across Node 20/22/Alpine).
 */
export class BridgeStore {
  private readonly filePath: string;
  private data: StoreSchema;

  constructor(filePath: string) {
    this.filePath = filePath;
    this.data = this.load();
  }

  private load(): StoreSchema {
    if (!existsSync(this.filePath)) {
      return { processedEvents: {}, contacts: {}, messages: [] };
    }
    const parsed = JSON.parse(readFileSync(this.filePath, 'utf8')) as Partial<StoreSchema>;
    return {
      processedEvents: parsed.processedEvents ?? {},
      contacts: parsed.contacts ?? {},
      messages: parsed.messages ?? [],
    };
  }

  private save(): void {
    mkdirSync(dirname(this.filePath), { recursive: true });
    const tmp = `${this.filePath}.tmp`;
    writeFileSync(tmp, JSON.stringify(this.data, null, 2), { encoding: 'utf8', mode: 0o600 });
    renameSync(tmp, this.filePath);
  }

  hasProcessed(eventId: string): boolean {
    return Object.prototype.hasOwnProperty.call(this.data.processedEvents, eventId);
  }

  markProcessed(eventId: string): void {
    this.data.processedEvents[eventId] = new Date().toISOString();
    this.save();
  }

  getContact(maxUserId: string): ContactRecord | undefined {
    return this.data.contacts[maxUserId];
  }

  findContactByEntityId(entityId: string): ContactRecord | undefined {
    return Object.values(this.data.contacts).find((c) => c.crmEntityId === String(entityId));
  }

  listContacts(): ContactRecord[] {
    return Object.values(this.data.contacts);
  }

  upsertContact(record: ContactRecord): void {
    this.data.contacts[record.maxUserId] = record;
    this.save();
  }

  appendMessage(record: MessageLogRecord): void {
    this.data.messages.push(record);
    this.save();
  }

  getMessagesForContact(maxUserId: string): MessageLogRecord[] {
    return this.data.messages.filter((m) => m.maxUserId === maxUserId);
  }

  /**
   * 152-FZ data deletion: removes the contact record and all stored messages for `maxUserId`.
   */
  purgeContact(maxUserId: string): { contactRemoved: boolean; messagesRemoved: number } {
    const contactRemoved = Object.prototype.hasOwnProperty.call(this.data.contacts, maxUserId);
    delete this.data.contacts[maxUserId];
    const before = this.data.messages.length;
    this.data.messages = this.data.messages.filter((m) => m.maxUserId !== maxUserId);
    const messagesRemoved = before - this.data.messages.length;
    this.save();
    return { contactRemoved, messagesRemoved };
  }

  stats(): { contacts: number; messages: number; processedEvents: number } {
    return {
      contacts: Object.keys(this.data.contacts).length,
      messages: this.data.messages.length,
      processedEvents: Object.keys(this.data.processedEvents).length,
    };
  }
}
