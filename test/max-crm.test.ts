import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { Readable } from 'node:stream';
import type { IncomingMessage, ServerResponse } from 'node:http';
import {
  AmoCrmAdapter,
  Bitrix24Adapter,
  BridgeStore,
  createBridgeHandler,
  MaxBotClient,
  MaxCrmBridge,
  normalizeMaxUpdate,
  sanitizeStartPayload,
} from '../src/index.js';
import type { RawMaxUpdate } from '../src/max.js';

const fixtureEvents = JSON.parse(
  readFileSync(join(process.cwd(), 'test', 'fixtures', 'max-events.json'), 'utf8'),
) as RawMaxUpdate[];

describe('MAX payload and event normalization', () => {
  it('sanitizes start payloads and normalizes bot_started + message_created', () => {
    expect(sanitizeStartPayload(' visit_123!@# ')).toBe('visit_123');
    const ev0 = normalizeMaxUpdate(fixtureEvents[0]);
    const ev1 = normalizeMaxUpdate(fixtureEvents[1]);
    expect(ev0?.type).toBe('bot_started');
    expect(ev0?.payload).toBe('visit_abc-123');
    expect(ev1?.type).toBe('message_created');
    expect(ev1?.eventId).toBe('msg:mid-101');
  });
});

describe('Bitrix24 adapter + bridge queue + idempotency + retries + reply + purge', () => {
  it('creates lead with payload, logs timeline comments, deduplicates events, retries failures, replies, and purges contact', async () => {
    const tmpDir = mkdtempSync(join(tmpdir(), 'max-crm-b24-'));
    try {
      const store = new BridgeStore(join(tmpDir, 'state.json'));
      const b24Calls: Array<{ url: string; body: Record<string, unknown> }> = [];
      const maxCalls: Array<{ url: string; body: Record<string, unknown> }> = [];
      let failOnce = true;

      const b24Fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        const body = JSON.parse(String(init?.body)) as Record<string, unknown>;
        if (url.includes('crm.lead.add') && failOnce) {
          failOnce = false;
          return new Response('temporary error', { status: 503 });
        }
        b24Calls.push({ url, body });
        if (url.includes('crm.lead.add')) {
          return new Response(JSON.stringify({ result: 777 }));
        }
        return new Response(JSON.stringify({ result: true }));
      }) as typeof globalThis.fetch;

      const maxFetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
        maxCalls.push({ url: String(input), body: JSON.parse(String(init?.body)) as Record<string, unknown> });
        return new Response(JSON.stringify({ message: { body: { mid: 'out-1' } } }));
      }) as typeof globalThis.fetch;

      const crm = new Bitrix24Adapter({
        webhookUrl: 'https://portal.example.test/rest/1/synthetic/',
        fetch: b24Fetch,
      });
      const max = new MaxBotClient({ token: 'synthetic-max', fetch: maxFetch });
      const bridge = new MaxCrmBridge({ store, crm, max, sleep: async () => {} });

      // Process bot_started + 2 messages
      for (const raw of fixtureEvents) {
        const ev = normalizeMaxUpdate(raw);
        if (ev) {
          const res = await bridge.enqueue(ev);
          expect(res.status).toBe('processed');
        }
      }

      // Duplicate delivery must be ignored (idempotent)
      const dup = await bridge.enqueue(normalizeMaxUpdate(fixtureEvents[1])!);
      expect(dup.status).toBe('duplicate');

      // Verify crm.lead.add fields (including payload -> UTM_CONTENT)
      expect(b24Calls).toHaveLength(2);
      expect(b24Calls[0].url).toContain('crm.lead.add.json');
      const fields = b24Calls[0].body.fields as Record<string, string>;
      expect(fields.TITLE).toBe('MAX: Alexey Demo');
      expect(fields.UTM_SOURCE).toBe('max_bot');
      expect(fields.UTM_CONTENT).toBe('visit_abc-123');

      // Second message went to crm.timeline.comment.add
      expect(b24Calls[1].url).toContain('crm.timeline.comment.add.json');

      // Manager reply by leadId sends to MAX and logs comment in Bitrix24
      await bridge.replyToContact({ crmEntityId: '777', text: 'Да, давайте в 15:00.' });
      expect(maxCalls).toHaveLength(1);
      expect(maxCalls[0].url).toContain('chat_id=5001');
      expect(maxCalls[0].body.text).toBe('Да, давайте в 15:00.');
      expect(b24Calls).toHaveLength(3);

      // 152-FZ purge removes contact and all messages
      const purged = store.purgeContact('1001');
      expect(purged).toEqual({ contactRemoved: true, messagesRemoved: 3 });
      expect(store.getContact('1001')).toBeUndefined();
      expect(store.getMessagesForContact('1001')).toEqual([]);
    } finally {
      rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});

describe('amoCRM adapter (OAuth2 refresh + chmod 600 + contact/lead/note)', () => {
  it('refreshes expired OAuth2 token, sets 0600 permissions, and creates contact + lead + note', async () => {
    const tmpDir = mkdtempSync(join(tmpdir(), 'max-crm-amo-'));
    try {
      const tokenFile = join(tmpDir, 'amo-tokens.json');
      writeFileSync(
        tokenFile,
        JSON.stringify({
          accessToken: 'expired-access',
          refreshToken: 'initial-refresh',
          expiresAt: Date.now() - 10_000,
        }),
      );

      const calls: string[] = [];
      const amoFetch = (async (input: RequestInfo | URL) => {
        const url = String(input);
        calls.push(url);
        if (url.endsWith('/oauth2/access_token')) {
          return new Response(
            JSON.stringify({
              access_token: 'fresh-access',
              refresh_token: 'fresh-refresh',
              expires_in: 3600,
            }),
          );
        }
        if (url.endsWith('/api/v4/contacts')) {
          return new Response(JSON.stringify({ _embedded: { contacts: [{ id: 10 }] } }));
        }
        if (url.endsWith('/api/v4/leads')) {
          return new Response(JSON.stringify({ _embedded: { leads: [{ id: 20 }] } }));
        }
        if (url.endsWith('/api/v4/leads/20/notes')) {
          return new Response(JSON.stringify({ _embedded: { notes: [{ id: 30 }] } }));
        }
        return new Response('Not Found', { status: 404 });
      }) as typeof globalThis.fetch;

      const amo = new AmoCrmAdapter({
        subdomain: 'demo',
        clientId: 'cid',
        clientSecret: 'csec',
        redirectUri: 'https://example.test/cb',
        tokenFile,
        fetch: amoFetch,
      });

      const created = await amo.createLeadOrDeal({
        user: { userId: '2001', name: 'Maria Demo' },
        firstMessage: 'Нужна консультация',
        payload: 'campaign_1',
      });

      expect(created).toEqual({ entityId: '20', contactId: '10' });
      expect(calls.some((u) => u.endsWith('/oauth2/access_token'))).toBe(true);
      expect(calls.some((u) => u.endsWith('/api/v4/leads/20/notes'))).toBe(true);

      const saved = JSON.parse(readFileSync(tokenFile, 'utf8')) as { accessToken: string };
      expect(saved.accessToken).toBe('fresh-access');
      const mode = statSync(tokenFile).mode & 0o777;
      expect(mode).toBe(0o600);
    } finally {
      rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});

describe('HTTP server: /healthz, /max/webhook, /bitrix/reply', () => {
  async function invokeHandler(
    handler: (req: IncomingMessage, res: ServerResponse) => Promise<void>,
    opts: { method: string; url: string; headers?: Record<string, string>; body?: string },
  ): Promise<{ status: number; body: string }> {
    const req = Readable.from(opts.body ? [opts.body] : []) as unknown as IncomingMessage;
    req.method = opts.method;
    req.url = opts.url;
    req.headers = opts.headers ?? {};

    let status = 200;
    let out = '';
    const res = {
      writeHead(code: number) {
        status = code;
        return this;
      },
      end(chunk?: string) {
        if (chunk) out += chunk;
      },
    } as unknown as ServerResponse;

    await handler(req, res);
    return { status, body: out };
  }

  it('enforces webhook secrets and routes webhook + reply', async () => {
    const tmpDir = mkdtempSync(join(tmpdir(), 'max-crm-http-'));
    const store = new BridgeStore(join(tmpDir, 'state.json'));
    const b24Fetch = (async () => new Response(JSON.stringify({ result: 555 }))) as typeof globalThis.fetch;
    const maxFetch = (async () => new Response(JSON.stringify({ message: { body: { mid: 'm1' } } }))) as typeof globalThis.fetch;

    const crm = new Bitrix24Adapter({ webhookUrl: 'https://b24.example.test/rest/1/k/', fetch: b24Fetch });
    const max = new MaxBotClient({ token: 'synthetic-max', fetch: maxFetch });
    const bridge = new MaxCrmBridge({ store, crm, max, sleep: async () => {} });

    const handler = createBridgeHandler({
      bridge,
      store,
      maxWebhookSecret: 'wh-sec',
      bitrixReplySecret: 'rep-sec',
    });

    try {
      // Healthz
      const h = await invokeHandler(handler, { method: 'GET', url: '/healthz' });
      expect(h.status).toBe(200);

      // Unauthorized webhook -> 401
      const unauth = await invokeHandler(handler, {
        method: 'POST',
        url: '/max/webhook',
        body: JSON.stringify(fixtureEvents[1]),
      });
      expect(unauth.status).toBe(401);

      // Authorized webhook -> 200
      const ok = await invokeHandler(handler, {
        method: 'POST',
        url: '/max/webhook',
        headers: { 'x-max-bot-api-secret': 'wh-sec' },
        body: JSON.stringify(fixtureEvents[1]),
      });
      expect(ok.status).toBe(200);

      // Authorized /bitrix/reply -> 200
      const rep = await invokeHandler(handler, {
        method: 'POST',
        url: '/bitrix/reply?secret=rep-sec',
        body: JSON.stringify({ leadId: 555, text: 'Ответ менеджера' }),
      });
      expect(rep.status).toBe(200);
    } finally {
      rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});
