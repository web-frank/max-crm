# Stage 2 Roadmap: Native Live Chat in CRM Operator Windows

Stage 1 creates leads/deals, logs timeline history, and replies via webhook or `/reply`. Native two-way operator live chat requires platform-registered connectors that cannot be built with an incoming webhook alone.

## 1. Bitrix24 Open Lines (`imconnector`)
Official docs: [Bitrix24 REST API — Custom Open Lines Connector (`imconnector`)](https://apidocs.bitrix24.com/api-reference/imopenlines/imconnector/index.html)

Required steps:
1. Create a local or Marketplace **OAuth2 application** on the Bitrix24 portal with scopes `imopenlines`, `imconnector`, `crm`.
2. Register the custom connector via `imconnector.register` (ID, display name, SVG icon, callback handler URL).
3. Activate the connector for a specific Open Line via `imconnector.activate` and bind event `OnImConnectorMessageAdd` via `event.bind`.
4. Forward incoming MAX messages into Open Lines with `imconnector.send.messages`.
5. Receive operator replies from `OnImConnectorMessageAdd`, send them to MAX, and confirm delivery via `imconnector.send.status.delivery`.
- `UNVERIFIED:` confirm whether current Bitrix24 cloud plans require a paid Marketplace subscription to install custom `imconnector` local apps.

## 2. amoCRM Chats API (Channels)
Official docs: [amoCRM Chats API](https://www.amocrm.ru/developers/content/chats/chat-start)

Required steps:
1. Register a custom chat channel by submitting a request to amoCRM technical support (receives `channel_id` and `channel_secret`).
2. Connect the channel to the target amoCRM account (`POST /v2/origin/custom/{channel_id}/connect`) to obtain `scope_id`.
3. Sign every Chats API request with `X-Signature` (HMAC-SHA1 over request body/headers per amoCRM spec) and send incoming MAX messages to `/v2/origin/custom/{scope_id}`.
4. Receive operator replies on your registered webhook URL and forward them to MAX.
- `UNVERIFIED:` confirm current amoCRM support approval requirements and turnaround time for new custom chat channels.
