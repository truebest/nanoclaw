import fs from 'fs';
import path from 'path';

import { DATA_DIR, GROUPS_DIR } from '../config.js';
import { createAgentGroup, getAgentGroup, getAgentGroupByFolder, updateAgentGroup } from '../db/agent-groups.js';
import { initDb } from '../db/connection.js';
import { ensureContainerConfig, updateContainerConfigScalars } from '../db/container-configs.js';
import {
  createMessagingGroup,
  createMessagingGroupAgent,
  getMessagingGroupAgentByPair,
  getMessagingGroupByPlatform,
  updateMessagingGroupAgent,
} from '../db/messaging-groups.js';
import { runMigrations } from '../db/migrations/index.js';
import { isUpgradeCurrent, writeUpgradeState } from '../upgrade-state.js';
import { updateManagedStatus } from './status.js';

function slug(input: string): string {
  return (
    input
      .trim()
      .toLowerCase()
      .replace(/[^a-z0-9_.-]+/g, '-')
      .replace(/^[^a-z0-9]+/g, '')
      .replace(/-+/g, '-')
      .replace(/[^a-z0-9]+$/g, '')
      .slice(0, 80) || 'managed-bot'
  );
}

function id(prefix: string): string {
  return `${prefix}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
}

function env(name: string, fallback = ''): string {
  return process.env[name]?.replace(/\\n/g, '\n').trim() || fallback;
}

const applicationId = env('FLUXER_APPLICATION_ID');
const botUserId = env('FLUXER_BOT_USER_ID');
if (!applicationId || !botUserId) {
  updateManagedStatus({
    bootstrap_ready: false,
    last_error: 'FLUXER_APPLICATION_ID and FLUXER_BOT_USER_ID are required',
  });
  throw new Error('FLUXER_APPLICATION_ID and FLUXER_BOT_USER_ID are required');
}

const db = initDb(path.join(DATA_DIR, 'v2.db'));
runMigrations(db);
if (!isUpgradeCurrent()) {
  writeUpgradeState({ via: 'fluxer-managed-bootstrap' });
}

const now = new Date().toISOString();
const name = env('NANOCLAW_MANAGED_AGENT_NAME', `bot-${applicationId}`);
const folder = slug(name);
const agentId = `ag-fluxer-${applicationId}`;
let agent = getAgentGroup(agentId) || getAgentGroupByFolder(folder);
if (!agent) {
  createAgentGroup({
    id: agentId,
    name,
    folder,
    agent_provider: null,
    created_at: now,
  });
  agent = getAgentGroup(agentId);
} else if (agent.name !== name) {
  updateAgentGroup(agent.id, { name });
  agent = getAgentGroup(agent.id);
}
if (!agent) throw new Error('Failed to create managed NanoClaw agent group');

db.prepare(
  `UPDATE messaging_group_agents
      SET ignored_message_policy = 'accumulate'
    WHERE agent_group_id = ?
      AND messaging_group_id IN (
        SELECT id
          FROM messaging_groups
         WHERE channel_type = 'fluxer'
           AND instance = 'fluxer'
      )`,
).run(agent.id);

ensureContainerConfig(agent.id);
updateContainerConfigScalars(agent.id, {
  provider: env('NANOCLAW_MANAGED_PROVIDER', 'openrouter'),
  model: env('NANOCLAW_MANAGED_MODEL', 'google/gemini-3.1-flash-lite'),
  assistant_name: name,
  cli_scope: 'disabled',
});

const groupDir = path.resolve(GROUPS_DIR, agent.folder);
fs.mkdirSync(groupDir, { recursive: true });
const personaPath = path.join(groupDir, '.seed.md');
if (!fs.existsSync(path.join(groupDir, 'CLAUDE.local.md')) && !fs.existsSync(personaPath)) {
  const persona = ['AGENTS.md', 'SOUL.md', 'TOOLS.md']
    .map((file) => {
      const value = env(`NANOCLAW_PERSONA_${file.replace('.md', '')}`);
      return value ? `# ${file}\n\n${value}` : '';
    })
    .filter(Boolean)
    .join('\n\n');
  fs.writeFileSync(
    personaPath,
    persona || `# ${name}\n\nYou are a managed Fluxer bot. Keep replies concise and useful.\n`,
  );
}

const platformId = `fluxer:${env('FLUXER_DEFAULT_CHANNEL_ID', '*')}`;
let mg = getMessagingGroupByPlatform('fluxer', platformId, 'fluxer');
if (!mg) {
  createMessagingGroup({
    id: `mg-fluxer-${applicationId}`,
    channel_type: 'fluxer',
    platform_id: platformId,
    instance: 'fluxer',
    name: env('FLUXER_DEFAULT_CHANNEL_NAME', 'general'),
    is_group: 1,
    unknown_sender_policy: 'public',
    denied_at: null,
    created_at: now,
  });
  mg = getMessagingGroupByPlatform('fluxer', platformId, 'fluxer');
}
if (!mg) throw new Error('Failed to create managed Fluxer messaging group');

const existingWiring = getMessagingGroupAgentByPair(mg.id, agent.id);
if (!existingWiring) {
  createMessagingGroupAgent({
    id: id('mga'),
    messaging_group_id: mg.id,
    agent_group_id: agent.id,
    engage_mode: 'mention',
    engage_pattern: null,
    sender_scope: 'all',
    ignored_message_policy: 'accumulate',
    session_mode: 'shared',
    priority: 0,
    created_at: now,
  });
} else if (existingWiring.ignored_message_policy !== 'accumulate') {
  updateMessagingGroupAgent(existingWiring.id, { ignored_message_policy: 'accumulate' });
}

console.log(`NanoClaw managed Fluxer bootstrap ready: ${agent.id} -> ${mg.id}`);
updateManagedStatus({
  bootstrap_ready: true,
  last_bootstrap_at: now,
  last_error: '',
});
