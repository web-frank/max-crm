**English** · [Русский](README.ru.md)

# max-crm

[![CI](https://github.com/web-frank/max-crm/actions/workflows/ci.yml/badge.svg)](https://github.com/web-frank/max-crm/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](LICENSE)

Bridge between a MAX messenger bot and Bitrix24 or amoCRM: captures `bot_started` deep-link payloads, creates leads/deals, logs message history in the CRM timeline, and delivers manager replies back to MAX. Zero runtime dependencies, no native modules.

<!-- GIF: docs/demo.gif -->

## Data flow (Stage 1)

```text
  Client in MAX ──(webhook or GET /updates)──▶ max-crm queue (idempotent + retry)
                                                   │
                 ┌─────────────────────────────────┴─────────────────────────────────┐
                 ▼                                                                   ▼
      Bitrix24 incoming webhook                                            amoCRM OAuth2 API
   crm.lead.add + timeline.comment                                   contacts + leads + notes
                 │                                                                   │
  Manager reply: POST /bitrix/reply  OR  GET /reply web page ──▶ MAX POST /messages ─┘
```

## What works now vs. Stage 2

- **Works in Stage 1 (this release):**
  - Receive MAX `bot_started` (with `?start=<payload>` attribution) and `message_created` via webhook (`POST /max/webhook`) or long polling (`max-crm poll`).
  - Bitrix24 incoming webhook adapter (`crm.lead.add` + `crm.timeline.comment.add`).
  - amoCRM OAuth2 adapter (contact + lead + note, automatic refresh, token file `chmod 600`).
  - Manager replies via Bitrix24 robot/webhook (`POST /bitrix/reply`) or built-in reply page (`GET /reply?secret=...`).
  - Atomic JSON store (`contacts`, `messages`, `processedEvents`), Docker/Compose, `/healthz`, and `max-crm purge --contact <id>`.
- **Not in Stage 1 (see [docs/ROADMAP.md](docs/ROADMAP.md)):**
  - Native operator live-chat window inside Bitrix24 Open Lines (`imconnector`) or amoCRM Chats API (requires portal app / support-approved channel registration).

## Install & 15-minute setup

```sh
git clone https://github.com/web-frank/max-crm.git
cd max-crm
cp .env.example .env
# Fill MAX_BOT_TOKEN, CRM_ADAPTER, BITRIX_WEBHOOK_URL (or AMO_*), and secrets
docker compose up -d
```

1. **Bitrix24:** create an Incoming Webhook in Bitrix24 with `crm` scope and set `BITRIX_WEBHOOK_URL`. For replies, add an automation robot calling `POST https://your-host/bitrix/reply?secret=<BITRIX_REPLY_SECRET>` with `{"leadId":"{{ID}}","text":"..."}`, or use `/reply?secret=<REPLY_UI_SECRET>`.
2. **MAX:** either register `https://your-host/max/webhook` with `MAX_WEBHOOK_SECRET`, or run `node dist/cli.js poll` (long polling, no public URL needed for inbound).

## CLI & Environment Options

| Command / Variable | Description |
| --- | --- |
| `max-crm serve` | Starts HTTP server (`/max/webhook`, `/bitrix/reply`, `/reply`, `/healthz`) |
| `max-crm poll` | Runs `GET /updates` long polling loop |
| `max-crm purge --contact <id>` | Deletes stored contact and message history for a MAX user ID (152-FZ) |
| `CRM_ADAPTER` | `bitrix24` (default) or `amocrm` |
| `MAX_WEBHOOK_SECRET` | Required header `x-max-bot-api-secret` (or `?secret=`) on `/max/webhook` |
| `BITRIX_REPLY_SECRET` | Required header `x-reply-secret` (or `?secret=`) on `/bitrix/reply` |
| `REPLY_UI_SECRET` | Required `?secret=` on `/reply` |

## Security & 152-FZ personal data

- **Secrets:** always set `MAX_WEBHOOK_SECRET`, `BITRIX_REPLY_SECRET`, and `REPLY_UI_SECRET`; terminate TLS in front of the container (Caddy/Nginx) and restrict `/bitrix/reply` and `/reply` by IP allowlist where possible.
- **Minimal data (152-FZ):** only `maxUserId`, `chatId`, display name/username, CRM entity ID, start payload, and message texts are stored locally. Delete a user's records on request with:
  ```sh
  node dist/cli.js purge --contact <max_user_id>
  ```
- **Token safety:** amoCRM OAuth tokens are saved with mode `0600`; bot tokens are never logged.

## What it doesn't do

It does not provide a native Bitrix24 Open Lines or amoCRM Chats operator UI in Stage 1 (see [docs/ROADMAP.md](docs/ROADMAP.md)), and it does not use native SQLite bindings (uses an atomic JSON store so it runs cleanly on any Node 20+ / Alpine host).

## Sources

- [MAX Developer Documentation](https://dev.max.ru)
- [Bitrix24 REST API — `crm.lead.add` & `crm.timeline.comment.add`](https://apidocs.bitrix24.com/)
- [amoCRM API v4 & OAuth2](https://www.amocrm.ru/developers/content/crm_platform/api-reference)

## Development

```sh
npm ci
npm run typecheck
npm run build
npm test
```

## License

MIT © 2026 Daniel Raskopin.

---

> **Test project.** Verified only against a mock MAX server, not yet against a live MAX bot. Expect API differences and please report them in issues.
