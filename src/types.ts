export interface MaxUserProfile {
  userId: string;
  name?: string;
  username?: string;
}

export interface MaxIncomingEvent {
  eventId: string;
  type: 'bot_started' | 'message_created';
  timestamp: number;
  chatId: string;
  user: MaxUserProfile;
  text?: string;
  payload?: string;
}

export interface ContactRecord {
  maxUserId: string;
  chatId: string;
  displayName: string;
  username?: string;
  payload?: string;
  crmAdapter: 'bitrix24' | 'amocrm';
  crmEntityId: string;
  crmContactId?: string;
  createdAt: string;
  updatedAt: string;
}

export interface MessageLogRecord {
  id: string;
  maxUserId: string;
  direction: 'in' | 'out';
  text: string;
  timestamp: string;
}

export interface CrmCreateResult {
  entityId: string;
  contactId?: string;
}

export interface CrmAdapter {
  readonly name: 'bitrix24' | 'amocrm';
  createLeadOrDeal(input: {
    user: MaxUserProfile;
    firstMessage: string;
    payload?: string;
  }): Promise<CrmCreateResult>;
  addTimelineMessage(entityId: string, text: string, direction: 'in' | 'out'): Promise<void>;
}
