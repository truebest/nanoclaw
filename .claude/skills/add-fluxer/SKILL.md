---
name: add-fluxer
description: Add Fluxer channel integration for NanoClaw.
---

# Add Fluxer Channel

Adds Fluxer bot channel support to NanoClaw. Unlike most channel skills, this
skill is self-contained: it copies the Fluxer adapter and registration test
from this skill's `resources/` directory, not from the `channels` branch.

## Install

### Pre-flight (idempotent)

Skip to **Credentials** if all of these are already in place:

- `src/channels/fluxer.ts` exists
- `src/channels/fluxer-registration.test.ts` exists
- `src/channels/index.ts` contains `import './fluxer.js';`

Otherwise continue. Every step below is safe to re-run.

### 1. Install the adapter from skill resources

```bash
bash setup/install-fluxer.sh
```

This copies:

- `.claude/skills/add-fluxer/resources/fluxer.ts` -> `src/channels/fluxer.ts`
- `.claude/skills/add-fluxer/resources/fluxer-registration.test.ts` -> `src/channels/fluxer-registration.test.ts`

It also appends this self-registration import to `src/channels/index.ts` if
missing:

```typescript
import './fluxer.js';
```

### 2. Build and validate

`setup/install-fluxer.sh` runs these by default:

```bash
pnpm run build
pnpm exec vitest run src/channels/fluxer-registration.test.ts
```

For Docker image builds only, skip validation with:

```bash
NANOCLAW_INSTALL_FLUXER_SKIP_VALIDATE=1 bash setup/install-fluxer.sh
```

`fluxer-registration.test.ts` imports the real channel barrel and asserts the
registry contains `fluxer`. It fails if the barrel import is deleted or drifts,
if the adapter fails to evaluate, or if the adapter stops registering itself.
The adapter consumes only NanoClaw core modules and Node globals, so there is
no npm adapter dependency to install.

## Credentials

### Required environment

Add to `.env`:

```bash
FLUXER_BASE_URL=https://your-fluxer-origin
FLUXER_BOT_TOKEN=your-bot-token
```

### Recommended environment

```bash
FLUXER_APPLICATION_ID=your-application-id
FLUXER_BOT_USER_ID=your-bot-user-id
```

### Optional managed-container environment

These are normally injected by Fluxer's managed bot provisioner:

```bash
FLUXER_INSTANCE_ID=fluxer
NANOCLAW_MANAGED_AGENT_GROUP_ID=ag-fluxer-your-application-id
FLUXER_DEFAULT_CHANNEL_ID=channel-id-or-star
FLUXER_DEFAULT_CHANNEL_NAME=channel-name
```

Sync to container:

```bash
mkdir -p data/env && cp .env data/env/env
```

## Non-interactive Setup

For setup automation, provide the required env vars and run:

```bash
FLUXER_BASE_URL=https://your-fluxer-origin \
FLUXER_BOT_TOKEN=your-bot-token \
bash setup/add-fluxer.sh
```

`setup/add-fluxer.sh` installs the adapter, validates the required env, writes
Fluxer env vars to `.env` and `data/env/env`, restarts the local NanoClaw
service using the existing install slug, and emits one `ADD_FLUXER` status
block.

## Next Steps

If you're in the middle of `/setup`, return to the setup flow now.

Otherwise, run `/manage-channels` to wire this channel to an agent group.

## Channel Info

- **type**: `fluxer`
- **platform-id-format**: `fluxer:{channelId}`
- **supports-threads**: no
- **typical-use**: Fluxer-managed bot containers, or manually configured Fluxer bot channels
- **default-isolation**: Managed Fluxer bots use their provisioned agent group. Manual installs should use separate agent groups for different bot identities or communities.
