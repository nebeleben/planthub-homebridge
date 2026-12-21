import { isIPv4 } from 'node:net';
import type { AlertConfig } from './alert.js';

export interface Config { host: string; port: number; pollIntervalMs: number; alerts: AlertConfig[] }

const DEFAULT_POLL_S = 60;

/** Null when there is no usable hub address: the plugin then does nothing. */
export function validateConfig(raw: Record<string, unknown>, warn: (msg: string) => void): Config | null {
  const address = typeof raw.host === 'string' ? raw.host.trim() : '';
  if (!address) return null;
  const hub = parseAddress(address);
  if (!hub) {
    warn(`"${address}" is not a hub address; use the hub's IP or name, like 192.168.1.20`);
    return null;
  }
  const poll = typeof raw.pollInterval === 'number' ? raw.pollInterval : DEFAULT_POLL_S;
  return {
    ...hub,
    pollIntervalMs: Math.min(3600, Math.max(10, poll)) * 1000,
    alerts: parseAlerts(raw.alerts, warn),
  };
}

/** Accepts a bare host as well as an address copied from the browser. */
function parseAddress(address: string): { host: string; port: number } | null {
  const [, host = '', port = '80'] = /^(?:http:\/\/)?([a-z0-9.-]+)(?::(\d+))?(?:[/?#]|$)/i.exec(address) ?? [];
  if (!host || /^https?$/i.test(host) || Number(port) > 65535) return null;
  // Only digits and dots must be a complete IP: "192.168.1" would become 192.168.0.1.
  if (/^[\d.]+$/.test(host) && !isIPv4(host)) return null;
  return { host, port: Number(port) };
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
