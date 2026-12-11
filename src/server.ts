import crypto from 'node:crypto';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { MaxCrmBridge } from './bridge.js';
import { normalizeMaxUpdate, type RawMaxUpdate } from './max.js';
import type { BridgeStore } from './store.js';

export interface ServerConfig {
  bridge: MaxCrmBridge;
  store: BridgeStore;
  maxWebhookSecret?: string;
  bitrixReplySecret?: string;
  replyUiSecret?: string;
}

function safeEqual(a: string, b: string): boolean {
  const ba = Buffer.from(a);
  const bb = Buffer.from(b);
  if (ba.length !== bb.length) return false;
  return crypto.timingSafeEqual(ba, bb);
}

async function readBody(req: IncomingMessage): Promise<string> {
  let body = '';
  for await (const chunk of req) {
    body += chunk;
    if (body.length > 256 * 1024) {
      throw new Error('Payload too large');
    }
  }
  return body;
}

function escapeHtml(str: string): string {
  return str
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function renderReplyPage(store: BridgeStore, secretParam: string): string {
  const contacts = store.listContacts();
  const options = contacts
    .map(
      (c) =>
        `<option value="${escapeHtml(c.maxUserId)}">${escapeHtml(c.displayName)} (CRM #${escapeHtml(c.crmEntityId)})</option>`,
    )
    .join('');

  return `<!doctype html>
<html lang="ru"><head><meta charset="utf-8"><title>max-crm — Ответ клиенту</title>
<style>body{font-family:system-ui,sans-serif;max-width:520px;margin:2rem auto;padding:0 1rem;color:#1a1a1a}
select,textarea,button{width:100%;padding:.6rem;margin:.4rem 0;box-sizing:border-box;font:inherit}</style></head>
<body><h1>Ответ клиенту в MAX</h1>
<form method="POST" action="/reply?secret=${encodeURIComponent(secretParam)}">
<label>Контакт<select name="maxUserId">${options}</select></label>
<label>Сообщение<textarea name="text" rows="4" required></textarea></label>
<button type="submit">Отправить в MAX</button>
</form></body></html>`;
}

export function createBridgeHandler(config: ServerConfig) {
  return async (req: IncomingMessage, res: ServerResponse): Promise<void> => {
    const url = new URL(req.url ?? '/', 'http://127.0.0.1');

    if (req.method === 'GET' && url.pathname === '/healthz') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ status: 'ok', ...config.store.stats() }));
      return;
    }

    if (req.method === 'POST' && url.pathname === '/max/webhook') {
      if (config.maxWebhookSecret) {
        const provided = String(req.headers['x-max-bot-api-secret'] ?? url.searchParams.get('secret') ?? '');
        if (!safeEqual(provided, config.maxWebhookSecret)) {
          res.writeHead(401, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ error: 'Invalid webhook secret' }));
          return;
        }
      }
      try {
        const raw = JSON.parse(await readBody(req)) as RawMaxUpdate;
        const normalized = normalizeMaxUpdate(raw);
        if (!normalized) {
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ ignored: true }));
          return;
        }
        const result = await config.bridge.enqueue(normalized);
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify(result));
      } catch (err) {
        res.writeHead(500, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: err instanceof Error ? err.message : 'Internal error' }));
      }
      return;
    }

    if (req.method === 'POST' && url.pathname === '/bitrix/reply') {
      if (config.bitrixReplySecret) {
        const provided = String(req.headers['x-reply-secret'] ?? url.searchParams.get('secret') ?? '');
        if (!safeEqual(provided, config.bitrixReplySecret)) {
          res.writeHead(401, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ error: 'Unauthorized reply request' }));
          return;
        }
      }
      try {
        const parsed = JSON.parse(await readBody(req)) as {
          leadId?: string | number;
          maxUserId?: string | number;
          text?: string;
        };
        if (!parsed.text?.trim()) {
          res.writeHead(400, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ error: 'text is required' }));
          return;
        }
        await config.bridge.replyToContact({
          maxUserId: parsed.maxUserId !== undefined ? String(parsed.maxUserId) : undefined,
          crmEntityId: parsed.leadId !== undefined ? String(parsed.leadId) : undefined,
          text: parsed.text.trim(),
        });
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ ok: true }));
      } catch (err) {
        res.writeHead(400, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: err instanceof Error ? err.message : 'Reply failed' }));
      }
      return;
    }

    if (url.pathname === '/reply') {
      const provided = String(url.searchParams.get('secret') ?? '');
      if (config.replyUiSecret && !safeEqual(provided, config.replyUiSecret)) {
        res.writeHead(401, { 'Content-Type': 'text/plain; charset=utf-8' });
        res.end('Unauthorized');
        return;
      }
      if (req.method === 'GET') {
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
        res.end(renderReplyPage(config.store, provided));
        return;
      }
      if (req.method === 'POST') {
        try {
          const form = new URLSearchParams(await readBody(req));
          const maxUserId = form.get('maxUserId') ?? '';
          const text = form.get('text')?.trim() ?? '';
          await config.bridge.replyToContact({ maxUserId, text });
          res.writeHead(200, { 'Content-Type': 'text/plain; charset=utf-8' });
          res.end('Sent');
        } catch (err) {
          res.writeHead(400, { 'Content-Type': 'text/plain; charset=utf-8' });
          res.end(err instanceof Error ? err.message : 'Error');
        }
        return;
      }
    }

    res.writeHead(404);
    res.end('Not Found');
  };
}

export function startBridgeServer(port: number, config: ServerConfig): Server {
  const server = createServer(createBridgeHandler(config));
  server.listen(port, '0.0.0.0');
  return server;
}
