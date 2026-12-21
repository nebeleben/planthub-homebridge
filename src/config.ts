import type { AlertConfig } from './alert.js';

export interface Config { host: string; port: number; pollIntervalMs: number; alerts: AlertConfig[] }

const DEFAULT_POLL_S = 60;

/** Null when there is no usable hub address: the plugin then does nothing. */
export function validateConfig(raw: Record<string, unknown>, warn: (msg: string) => void): Config | null {
  const address = typeof raw.host === 'string' ? raw.host.trim() : '';
  if (!address) return null;
  const url = parseAddress(address);
  if (!url) {
    warn(`"${address}" is not a hub address; use a name or IP like planthub-1a2b.local or 192.168.1.20`);
    return null;
  }
  const poll = typeof raw.pollInterval === 'number' ? raw.pollInterval : DEFAULT_POLL_S;
  return {
    host: url.hostname,
    port: url.port ? Number(url.port) : 80,
    pollIntervalMs: Math.min(3600, Math.max(10, poll)) * 1000,
    alerts: parseAlerts(raw.alerts, warn),
  };
}

/** Accepts a bare host as well as an address copied from the browser. */
function parseAddress(address: string): URL | null {
  try {
    return new URL(/^https?:\/\//i.test(address) ? address : `http://${address}`);
  } catch {
    return null;
  }
}

function parseAlerts(raw: unknown, warn: (msg: string) => void): AlertConfig[] {
  const alerts: AlertConfig[] = [];
  for (const item of Array.isArray(raw) ? raw : []) {
    const entry = (item ?? {}) as { plant?: unknown; below?: unknown };
    const plant = String(entry.plant ?? '').trim();
    const below = Number(entry.below ?? NaN);
    if (!plant) {
      warn('ignoring an alert without a plant');
    } else if (!(below >= 1 && below <= 95)) {
      warn(`ignoring the alert for "${plant}": the moisture limit must be between 1 and 95`);
    } else {
      alerts.push({ plant, below });
    }
  }
  return alerts;
}
