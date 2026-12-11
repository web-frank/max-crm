[English](README.md) · **Русский**

# max-crm

[![CI](https://github.com/web-frank/max-crm/actions/workflows/ci.yml/badge.svg)](https://github.com/web-frank/max-crm/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](LICENSE)

Сервис-мост между ботом мессенджера MAX и CRM (Bitrix24 / amoCRM): принимает обращения и `payload` из ссылки `start`, создаёт лид или сделку, пишет историю сообщений в таймлайн и отправляет ответы менеджера обратно в MAX. Ноль runtime-зависимостей и нативных модулей.

<!-- GIF: docs/demo.gif -->

## Схема потока (Этап 1)

```text
  Клиент в MAX ──(webhook или GET /updates)──▶ очередь max-crm (идемпотентность + ретраи)
                                                   │
                 ┌─────────────────────────────────┴─────────────────────────────────┐
                 ▼                                                                   ▼
      Bitrix24 входящий вебхук                                              amoCRM OAuth2 API
   crm.lead.add + timeline.comment                                     контакты + сделки + примечания
                 │                                                                   │
  Ответ менеджера: POST /bitrix/reply ИЛИ страница GET /reply ──▶ MAX POST /messages ┘
```

## Что работает сейчас и чего нет (Этап 2)

- **Работает сейчас (Этап 1):**
  - Приём событий MAX `bot_started` (с `payload` из ссылки `https://max.ru/<bot>?start=<payload>`) и `message_created` через webhook (`POST /max/webhook`) или long polling (`max-crm poll`).
  - Адаптер Bitrix24 через входящий вебхук (`crm.lead.add` + `crm.timeline.comment.add`).
  - Адаптер amoCRM через OAuth2 (контакт + сделка + примечания, авто-refresh, файл токенов с правами `600`).
  - Ответ менеджера клиенту: через робота/вебхук Bitrix24 на `POST /bitrix/reply` или через встроенную страницу `GET /reply?secret=...`.
  - Атомарное хранилище состояния, Docker/Compose, `/healthz` и удаление данных `max-crm purge --contact <id>`.
- **Чего нет в Этапе 1 (см. [docs/ROADMAP.md](docs/ROADMAP.md)):**
  - Живого чата в окне оператора («Открытые линии» Bitrix24 через `imconnector` и «Чаты» amoCRM через регистрацию канала в поддержке).

## Подключение за 15 минут

```sh
git clone https://github.com/web-frank/max-crm.git
cd max-crm
cp .env.example .env
# Заполните MAX_BOT_TOKEN, CRM_ADAPTER, BITRIX_WEBHOOK_URL (или AMO_*) и секреты
docker compose up -d
```

1. **Bitrix24:** создайте входящий вебхук с правами `crm` и пропишите `BITRIX_WEBHOOK_URL`. Для ответов настройте робота с POST на `https://ваш-домен/bitrix/reply?secret=<BITRIX_REPLY_SECRET>` (`{"leadId":"{{ID}}","text":"..."}`) либо откройте `/reply?secret=<REPLY_UI_SECRET>`.
2. **MAX:** укажите webhook `https://ваш-домен/max/webhook` с `MAX_WEBHOOK_SECRET`, либо запустите `node dist/cli.js poll` (long polling).

## Команды и переменные

| Команда / переменная | Описание |
| --- | --- |
| `max-crm serve` | HTTP-сервер (`/max/webhook`, `/bitrix/reply`, `/reply`, `/healthz`) |
| `max-crm poll` | Режим long polling `GET /updates` |
| `max-crm purge --contact <id>` | Удаление контакта и всех сообщений по запросу (152-ФЗ) |
| `CRM_ADAPTER` | `bitrix24` (по умолчанию) или `amocrm` |
| `MAX_WEBHOOK_SECRET` | Секрет заголовка `x-max-bot-api-secret` (или `?secret=`) для `/max/webhook` |
| `BITRIX_REPLY_SECRET` | Секрет для `/bitrix/reply` |
| `REPLY_UI_SECRET` | Секрет `?secret=` для страницы `/reply` |

## Безопасность и 152-ФЗ

- **Защита эндпоинтов:** обязательно задайте `MAX_WEBHOOK_SECRET`, `BITRIX_REPLY_SECRET` и `REPLY_UI_SECRET`; поставьте сервис за HTTPS-прокси (Caddy/Nginx) и ограничьте доступ к `/bitrix/reply` и `/reply` по IP.
- **Персональные данные (152-ФЗ):** хранятся только минимально необходимые поля (`maxUserId`, `chatId`, имя/username, ID сущности CRM, `payload` и тексты сообщений). Удаление данных клиента по запросу:
  ```sh
  node dist/cli.js purge --contact <max_user_id>
  ```
- **Токены:** токены amoCRM сохраняются с правами `0600`; токены не попадают в логи.

## Чего это не делает

Не заменяет нативное окно оператора «Открытых линий» Bitrix24 / «Чатов» amoCRM (подробнее в [docs/ROADMAP.md](docs/ROADMAP.md)) и не использует нативный SQLite-модуль (атомарное JSON-хранилище собирается везде без компиляции C++).

## Источники

- [Документация разработчиков MAX](https://dev.max.ru)
- [Bitrix24 REST API](https://apidocs.bitrix24.com/)
- [amoCRM API v4 и OAuth2](https://www.amocrm.ru/developers/content/crm_platform/api-reference)

## Разработка

```sh
npm ci
npm run typecheck
npm run build
npm test
```

## Лицензия

MIT © 2026 Daniel Raskopin.

---

> **Тестовый проект.** Проверен только на тестовом сервере MAX, не на живом боте. Возможны расхождения с настоящим API, о них можно писать в issues.
