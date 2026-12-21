import { describe, expect, it } from 'vitest';
import { alertFor, isDry } from '../src/alert.js';
import { validateConfig } from '../src/config.js';
import { displayName, homeKitName } from '../src/names.js';

function check(raw: Record<string, unknown>) {
  const warnings: string[] = [];
  return { config: validateConfig(raw, (m) => warnings.push(m)), warnings };
}

describe('validateConfig', () => {
  it('is null without a hub address, so the plugin does nothing', () => {
    expect(check({}).config).toBeNull();
    expect(check({ host: '   ' }).config).toBeNull();
  });

  it('defaults to one poll a minute and no alerts', () => {
    expect(check({ host: 'planthub-b69c.lan' })).toEqual({
      config: { host: 'planthub-b69c.lan', port: 80, pollIntervalMs: 60_000, alerts: [] }, warnings: [],
    });
  });

  it('accepts an address pasted from the browser', () => {
    expect(check({ host: ' http://192.168.1.5/#/plants ' }).config).toMatchObject({ host: '192.168.1.5', port: 80 });
    expect(check({ host: '192.168.1.5:8080' }).config).toMatchObject({ host: '192.168.1.5', port: 8080 });
  });

  it('rejects an address that is not one', () => {
    const { config, warnings } = check({ host: 'my hub' });
    expect(config).toBeNull();
    expect(warnings[0]).toContain('my hub');
  });

  it('keeps the poll interval between 10 seconds and 1 hour', () => {
    expect(check({ host: 'h', pollInterval: 1 }).config?.pollIntervalMs).toBe(10_000);
    expect(check({ host: 'h', pollInterval: 99999 }).config?.pollIntervalMs).toBe(3_600_000);
    expect(check({ host: 'h', pollInterval: 'x' }).config?.pollIntervalMs).toBe(60_000);
  });

  it('takes alerts by name or number and drops broken ones with a warning', () => {
    const { config, warnings } = check({ host: 'h', alerts: [
      { plant: ' Monstera ', below: 25 }, { plant: 3, below: '30' },
      { below: 20 }, { plant: 'Ficus' }, { plant: 'Ficus', below: 0 }, { plant: 'Ficus', below: 96 }, null,
    ] });
    expect(config?.alerts).toEqual([{ plant: 'Monstera', below: 25 }, { plant: '3', below: 30 }]);
    expect(warnings).toHaveLength(5);
  });
});

describe('alertFor', () => {
  const alerts = [{ plant: 'monstera', below: 25 }, { plant: '3', below: 30 }, { plant: 'Plant 7', below: 40 }];

  it('finds a plant by name, whatever the case', () => {
    expect(alertFor(alerts, { id: 1, name: 'Monstera' })?.below).toBe(25);
  });
  it('finds a plant by number, and an unnamed one by the name the hub shows', () => {
    expect(alertFor(alerts, { id: 3, name: 'Ficus' })?.below).toBe(30);
    expect(alertFor(alerts, { id: 7, name: '' })?.below).toBe(40);
  });
  it('prefers the name when another plant is called like a number', () => {
    const both = [{ plant: '3', below: 30 }, { plant: 'Ficus', below: 10 }];
    expect(alertFor(both, { id: 3, name: 'Ficus' })?.below).toBe(10);
  });
  it('is undefined for a plant without an alert', () => {
    expect(alertFor(alerts, { id: 2, name: 'Basil' })).toBeUndefined();
  });
});

describe('isDry', () => {
  it('starts below the limit, not at it', () => {
    expect(isDry(false, 25, 25)).toBe(false);
    expect(isDry(false, 24, 25)).toBe(true);
  });
  it('clears only 3 points above the limit, so it does not flicker', () => {
    expect(isDry(true, 27, 25)).toBe(true);
    expect(isDry(true, 28, 25)).toBe(false);
  });
});

describe('names', () => {
  it('shows an unnamed plant like the hub does', () => {
    expect(displayName({ id: 4, name: '' })).toBe('Plant 4');
    expect(displayName({ id: 4, name: 'Basil' })).toBe('Basil');
  });
  it('drops what HomeKit does not accept', () => {
    expect(homeKitName('Basil', 'Plant 4')).toBe('Basil');
    expect(homeKitName('🌿 Mom\u2019s "Ficus"!', 'Plant 4')).toBe('Mom\u2019s Ficus');
    expect(homeKitName('Büro-Efeu (Süd)', 'Plant 4')).toBe('Büro-Efeu (Süd');
    expect(homeKitName('🌿🌿', 'Plant 4')).toBe('Plant 4');
  });
});
