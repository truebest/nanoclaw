import { readManagedStatus } from './status.js';

const MAX_STALE_MS = Number.parseInt(process.env.NANOCLAW_HEALTH_MAX_STALE_MS || '0', 10);

const status = readManagedStatus();
const updatedAt = status.updated_at ? Date.parse(status.updated_at) : Number.NaN;
const stale = MAX_STALE_MS > 0 && (Number.isFinite(updatedAt) ? Date.now() - updatedAt > MAX_STALE_MS : true);

if (!status.bootstrap_ready) {
  console.error('NanoClaw managed bootstrap is not ready');
  process.exit(1);
}

if (!status.gateway_connected) {
  console.error(status.last_error || 'NanoClaw Fluxer gateway is not connected');
  process.exit(1);
}

if (stale) {
  console.error('NanoClaw managed status is stale');
  process.exit(1);
}

process.exit(0);
