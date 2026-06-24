# Remove Fluxer

Every step is idempotent — safe to re-run.

## 1. Remove the adapter

Delete the self-registration import from `src/channels/index.ts` (skip if
already gone):

```typescript
import './fluxer.js';
```

Then delete the copied adapter and its registration test:

```bash
rm -f src/channels/fluxer.ts src/channels/fluxer-registration.test.ts
```

Do this only after the phase-1 transition is complete. Current managed Fluxer
containers still rely on the built-in committed adapter/import.

## 2. Remove credentials

Remove these from `.env`, then re-sync to the container:

```bash
FLUXER_BASE_URL
FLUXER_BOT_TOKEN
FLUXER_APPLICATION_ID
FLUXER_BOT_USER_ID
FLUXER_INSTANCE_ID
NANOCLAW_MANAGED_AGENT_GROUP_ID
FLUXER_DEFAULT_CHANNEL_ID
FLUXER_DEFAULT_CHANNEL_NAME
```

```bash
mkdir -p data/env && cp .env data/env/env
```

## 3. Rebuild and restart

```bash
pnpm run build
source setup/lib/install-slug.sh
launchctl kickstart -k gui/$(id -u)/$(launchd_label)  # macOS
# Linux: systemctl --user restart $(systemd_unit)
```
