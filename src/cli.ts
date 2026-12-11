import {
  AmoCrmAdapter,
  Bitrix24Adapter,
  BridgeStore,
  MaxBotClient,
  MaxCrmBridge,
  normalizeMaxUpdate,
  startBridgeServer,
} from './index.js';
import type { CrmAdapter } from './types.js';

function buildAdapterFromEnv(): CrmAdapter {
  const kind = (process.env.CRM_ADAPTER ?? 'bitrix24').toLowerCase();
  if (kind === 'amocrm') {
    return new AmoCrmAdapter({
      subdomain: process.env.AMO_SUBDOMAIN ?? '',
      clientId: process.env.AMO_CLIENT_ID ?? '',
      clientSecret: process.env.AMO_CLIENT_SECRET ?? '',
      redirectUri: process.env.AMO_REDIRECT_URI ?? '',
      tokenFile: process.env.AMO_TOKEN_FILE ?? 'data/amo-tokens.json',
    });
  }
  return new Bitrix24Adapter({ webhookUrl: process.env.BITRIX_WEBHOOK_URL ?? '' });
}

export async function runCli(argv: readonly string[]): Promise<number> {
  const args = [...argv];
  const cmd = args[0];

  if (!cmd || cmd === '-h' || cmd === '--help') {
    console.log(
      [
        'Usage:',
        '  max-crm serve                   Start HTTP server (webhook + /bitrix/reply + /reply + /healthz)',
        '  max-crm poll                    Run MAX GET /updates long-polling loop',
        '  max-crm purge --contact <id>    Delete all stored data for a MAX user ID (152-FZ)',
      ].join('\n'),
    );
    return 0;
  }

  const stateFile = process.env.STATE_FILE ?? 'data/max-crm-state.json';
  const store = new BridgeStore(stateFile);

  if (cmd === 'purge') {
    const idx = args.indexOf('--contact');
    const contactId = idx >= 0 ? args[idx + 1] : '';
    if (!contactId) {
      console.error('Usage: max-crm purge --contact <max_user_id>');
      return 2;
    }
    const res = store.purgeContact(contactId);
    console.log(
      `Purged contact ${contactId}: contactRemoved=${res.contactRemoved}, messagesRemoved=${res.messagesRemoved}`,
    );
    return 0;
  }

  const maxToken = process.env.MAX_BOT_TOKEN ?? '';
  if (!maxToken) {
    console.error('MAX_BOT_TOKEN is required.');
    return 1;
  }

  const max = new MaxBotClient({ token: maxToken });
  const crm = buildAdapterFromEnv();
  const bridge = new MaxCrmBridge({ store, crm, max });

  if (cmd === 'serve') {
    const port = Number(process.env.PORT ?? 8080);
    startBridgeServer(port, {
      bridge,
      store,
      maxWebhookSecret: process.env.MAX_WEBHOOK_SECRET || undefined,
      bitrixReplySecret: process.env.BITRIX_REPLY_SECRET || undefined,
      replyUiSecret: process.env.REPLY_UI_SECRET || undefined,
    });
    console.log(`max-crm HTTP server listening on :${port} (adapter=${crm.name})`);
    return 0;
  }

  if (cmd === 'poll') {
    let marker: number | undefined;
    console.log(`max-crm polling MAX GET /updates (adapter=${crm.name})`);
    // eslint-disable-next-line no-constant-condition
    while (true) {
      try {
        const batch = await max.getUpdates(marker, 25);
        if (batch.marker !== undefined) marker = batch.marker;
        for (const raw of batch.updates) {
          const ev = normalizeMaxUpdate(raw);
          if (ev) await bridge.enqueue(ev);
        }
      } catch (err) {
        console.error(`Poll error: ${err instanceof Error ? err.message : String(err)}`);
        await new Promise((r) => setTimeout(r, 3000));
      }
    }
  }

  console.error(`Unknown command: ${cmd}`);
  return 2;
}

const isDirectExecution =
  typeof process !== 'undefined' &&
  process.argv[1] &&
  (process.argv[1].endsWith('cli.js') || process.argv[1].endsWith('max-crm'));

if (isDirectExecution) {
  runCli(process.argv.slice(2)).then((code) => {
    if (code !== 0) process.exitCode = code;
  });
}
