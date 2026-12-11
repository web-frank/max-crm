# Contributing

Keep runtime dependencies at zero (no native modules).

## Running locally

```sh
npm ci
npm run typecheck
npm run build
npm test
```

## Pull requests

Use mocked `fetch` for MAX, Bitrix24, and amoCRM calls in tests. Never commit real webhook URLs, OAuth tokens, or client PII.
