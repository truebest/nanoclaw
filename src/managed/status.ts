import fs from 'fs';
import path from 'path';

import { DATA_DIR } from '../config.js';

export type ManagedStatus = {
  bootstrap_ready?: boolean;
  gateway_connected?: boolean;
  last_bootstrap_at?: string;
  last_gateway_connected_at?: string;
  last_gateway_disconnected_at?: string;
  last_inbound_at?: string;
  last_outbound_at?: string;
  last_error?: string;
  updated_at?: string;
};

const STATUS_FILE = process.env.NANOCLAW_MANAGED_STATUS_FILE || path.join(DATA_DIR, 'managed-status.json');

function sanitize(value: unknown): string {
  const text = value instanceof Error ? value.message : String(value ?? '');
  return text
    .replace(/(Bot\s+)[A-Za-z0-9._~+/=-]+/gu, '$1[redacted]')
    .replace(/(Bearer\s+)[A-Za-z0-9._~+/=-]+/gu, '$1[redacted]')
    .replace(/sk-or-v1-[A-Za-z0-9]+/gu, '[redacted-openrouter-key]')
    .slice(0, 500);
}

export function managedStatusPath(): string {
  return STATUS_FILE;
}

export function readManagedStatus(): ManagedStatus {
  try {
    const parsed = JSON.parse(fs.readFileSync(STATUS_FILE, 'utf8')) as unknown;
    return parsed && typeof parsed === 'object' ? (parsed as ManagedStatus) : {};
  } catch {
    return {};
  }
}

export function updateManagedStatus(patch: ManagedStatus): void {
  try {
    fs.mkdirSync(path.dirname(STATUS_FILE), { recursive: true });
    const next: ManagedStatus = {
      ...readManagedStatus(),
      ...patch,
      updated_at: new Date().toISOString(),
    };
    if (next.last_error) next.last_error = sanitize(next.last_error);
    const tmp = `${STATUS_FILE}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, `${JSON.stringify(next, null, 2)}\n`, { mode: 0o600 });
    fs.renameSync(tmp, STATUS_FILE);
  } catch {
    // Status is best-effort and must never take down the bot runtime.
  }
}

export function recordManagedError(error: unknown): void {
  updateManagedStatus({ last_error: sanitize(error) });
}
