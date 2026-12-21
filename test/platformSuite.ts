import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { API, Logging, PlatformAccessory } from 'homebridge';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Plant } from '../src/hubClient.js';
import { PlantHubPlatform } from '../src/platform.js';

/** All tests of the platform, against the given Homebridge's own API object, so
 *  services and characteristics are the real ones. */
export function platformSuite(HomebridgeAPI: new () => unknown): void {
  const BASIL: Plant = { id: 1, name: 'Basil', temp: 21.4, moisture: 40, lux: 300, battery: null, stale: false };
  const FICUS: Plant = { ...BASIL, id: 2, name: 'Ficus', moisture: 60 };

  /** What the fake hub answers right now; plants null = the hub doesn't answer. */
  let hub: { hub_id?: string; version: string; plants: Plant[] | null };
  let server: Server;
  let homes: Home[];

  /** One Homebridge run: the plugin plus every accessory it has registered. */
  class Home {
    readonly api = new HomebridgeAPI() as unknown as API & { signalFinished(): void; signalShutdown(): void };
    readonly accessories: PlatformAccessory[] = [];
    readonly log: string[] = [];
    readonly platform: PlantHubPlatform;

    constructor(config: Record<string, unknown> = {}, cached: PlatformAccessory[] = []) {
      const on = this.api.on.bind(this.api) as unknown as (e: string, f: (a: PlatformAccessory[]) => void) => void;
      on('registerPlatformAccessories', (a) => this.accessories.push(...a));
      on('unregisterPlatformAccessories', (a) => a.forEach((x) => this.accessories.splice(this.accessories.indexOf(x), 1)));
      const write = (level: string) => (m: string) => { if (level !== 'debug') this.log.push(`${level}: ${m}`); };
      const log = { info: write('info'), warn: write('warn'), error: write('error'), debug: write('debug') } as unknown as Logging;
      const address = `127.0.0.1:${(server.address() as AddressInfo).port}`;
      this.platform = new PlantHubPlatform(log, { platform: 'PlantHub', host: address, ...config }, this.api);
      for (const a of cached) { this.accessories.push(a); this.platform.configureAccessory(a); }
      homes.push(this);
    }

    plant(name: string) { return this.accessories.find((a) => a.displayName === name)!; }

    /** Reads a value the way the Home app does; throws when Home shows "No Response". */
    async read(plant: string, service: 'HumiditySensor' | 'TemperatureSensor' | 'LightSensor' | 'Battery' | 'ContactSensor',
      characteristic: 'CurrentRelativeHumidity' | 'CurrentTemperature' | 'CurrentAmbientLightLevel' | 'BatteryLevel' | 'StatusLowBattery' | 'ContactSensorState') {
      const { Service, Characteristic } = this.api.hap;
      return this.plant(plant).getService(Service[service])!.getCharacteristic(Characteristic[characteristic]).handleGetRequest();
    }
    moisture(plant = 'Basil') { return this.read(plant, 'HumiditySensor', 'CurrentRelativeHumidity'); }
    async alert(plant = 'Basil') { return (await this.read(plant, 'ContactSensor', 'ContactSensorState')) === 1 ? 'open' : 'closed'; }
    has(plant: string, service: 'ContactSensor' | 'Battery' | 'LightSensor' | 'HumiditySensor') {
      return this.plant(plant).getService(this.api.hap.Service[service]) !== undefined;
    }

    /** Homebridge restarts: accessories go through its cache file and come back. */
    restart(config: Record<string, unknown> = {}): Home {
      this.api.signalShutdown();
      const Accessory = this.api.platformAccessory;
      const cached = this.accessories.map((a) =>
        Accessory.deserialize(JSON.parse(JSON.stringify(Accessory.serialize(a)))) as PlatformAccessory);
      return new Home(config, cached);
    }
  }

  beforeEach(async () => {
    homes = [];
    hub = { hub_id: '7c4fadd1b69c', version: '1.1.0', plants: [BASIL] };
    server = createServer((req, res) => {
      if (!hub.plants) { res.destroy(); return; }
      res.end(JSON.stringify(req.url === '/api/v1/status' ? hub : { plants: hub.plants }));
    });
    await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  });
  afterEach(() => { homes.forEach((h) => h.api.signalShutdown()); server.close(); });

  describe('plants in Home', () => {
    it('adds every plant with its values', async () => {
      hub.plants = [BASIL, { ...FICUS, battery: 15 }];
      const home = new Home(); await home.platform.start();
      expect(home.accessories.map((a) => a.displayName)).toEqual(['Basil', 'Ficus']);
      expect(await home.moisture()).toBe(40);
      expect(await home.read('Basil', 'TemperatureSensor', 'CurrentTemperature')).toBeCloseTo(21.4);
      expect(await home.read('Basil', 'LightSensor', 'CurrentAmbientLightLevel')).toBe(300);
      expect(await home.read('Ficus', 'Battery', 'BatteryLevel')).toBe(15);
      expect(await home.read('Ficus', 'Battery', 'StatusLowBattery')).toBe(1);
    });

    it('starts when Homebridge is ready and stops with it', async () => {
      const home = new Home(); home.api.signalFinished();
      await vi.waitFor(() => expect(home.accessories).toHaveLength(1));
    });

    it('adds a sensor only once there is a value for it', async () => {
      hub.plants = [{ ...BASIL, lux: null }, { ...FICUS, temp: null, moisture: null, lux: null }];
      const home = new Home(); await home.platform.start();
      expect(home.accessories.map((a) => a.displayName)).toEqual(['Basil']);
      expect(home.has('Basil', 'LightSensor')).toBe(false);
      expect(home.has('Basil', 'Battery')).toBe(false);
      hub.plants = [{ ...BASIL, battery: 80 }]; await home.platform.poll();
      expect(await home.read('Basil', 'Battery', 'StatusLowBattery')).toBe(0);
    });

    it('keeps the last value while the hub has none', async () => {
      const home = new Home(); await home.platform.start();
      hub.plants = [{ ...BASIL, moisture: null }]; await home.platform.poll();
      expect(await home.moisture()).toBe(40);
    });

    it('fits extreme values into what HomeKit allows', async () => {
      hub.plants = [{ ...BASIL, lux: 0, temp: -12.5 }, { ...FICUS, lux: 250_000 }];
      const home = new Home(); await home.platform.start();
      expect(await home.read('Basil', 'LightSensor', 'CurrentAmbientLightLevel')).toBeCloseTo(0.0001, 5);
      expect(await home.read('Basil', 'TemperatureSensor', 'CurrentTemperature')).toBe(-12.5);
      expect(await home.read('Ficus', 'LightSensor', 'CurrentAmbientLightLevel')).toBe(100_000);
    });

    it('follows a rename on the hub without replacing the plant', async () => {
      const home = new Home(); await home.platform.start();
      const before = home.accessories[0];
      hub.plants = [{ ...BASIL, name: 'Thai basil' }]; await home.platform.poll();
      expect(home.accessories).toEqual([before]);
      const { Service, Characteristic } = home.api.hap;
      const label = home.plant('Thai basil').getService(Service.HumiditySensor)!.getCharacteristic(Characteristic.ConfiguredName);
      expect(label.value).toBe('Thai basil moisture');
      label.updateValue('My label');                                   // renamed in the Home app
      hub.plants = [BASIL]; await home.platform.poll();
      expect(label.value).toBe('My label');
    });

    it('removes a deleted plant after 3 polls', async () => {
      hub.plants = [BASIL, FICUS];
      const home = new Home(); await home.platform.start();
      hub.plants = [BASIL];
      await home.platform.poll(); await home.platform.poll();
      expect(home.accessories).toHaveLength(2);
      await home.platform.poll();
      expect(home.accessories.map((a) => a.displayName)).toEqual(['Basil']);
    });
  });

  describe('No Response instead of old numbers', () => {
    it('for a stale reading, until a new one arrives', async () => {
      const home = new Home(); await home.platform.start();
      hub.plants = [{ ...BASIL, stale: true }]; await home.platform.poll();
      await expect(home.moisture()).rejects.toBeDefined();
      hub.plants = [{ ...BASIL, moisture: 41 }]; await home.platform.poll();
      expect(await home.moisture()).toBe(41);
    });

    it('for a hub that is offline, after 3 polls, without removing anything', async () => {
      const home = new Home(); await home.platform.start();
      hub.plants = null;
      await home.platform.poll(); await home.platform.poll();
      expect(await home.moisture()).toBe(40);
      for (let i = 0; i < 5; i++) await home.platform.poll();
      await expect(home.moisture()).rejects.toBeDefined();
      expect(home.accessories).toHaveLength(1);
      expect(home.log.filter((l) => l.startsWith('warn'))).toHaveLength(1);
      hub.plants = [BASIL]; await home.platform.poll();
      expect(await home.moisture()).toBe(40);
    });

    it('when Homebridge starts while the hub is offline', async () => {
      const first = new Home(); await first.platform.start();
      hub.plants = null;
      const home = first.restart(); await home.platform.start();
      expect(home.accessories).toHaveLength(1);
      await expect(home.moisture()).rejects.toBeDefined();
    });
  });

  describe('needs water', () => {
    const alerts = [{ plant: 'basil', below: 25 }];
    const dryTo = async (home: Home, moisture: number, stale = false) => {
      hub.plants = [{ ...BASIL, moisture, stale }]; await home.platform.poll();
    };

    it('is there only for plants that have an alert', async () => {
      hub.plants = [BASIL, FICUS];
      const home = new Home({ alerts }); await home.platform.start();
      expect(home.has('Ficus', 'ContactSensor')).toBe(false);
      expect(await home.alert()).toBe('closed');
    });

    it('opens below the limit and closes 3 points above it', async () => {
      const home = new Home({ alerts }); await home.platform.start();
      await dryTo(home, 24); expect(await home.alert()).toBe('open');
      await dryTo(home, 27); expect(await home.alert()).toBe('open');
      await dryTo(home, 28); expect(await home.alert()).toBe('closed');
    });

    it('stays as it was over a stale reading and a restart', async () => {
      const first = new Home({ alerts }); await first.platform.start();
      await dryTo(first, 24); await dryTo(first, 60, true);
      await expect(first.alert()).rejects.toBeDefined();
      hub.plants = [{ ...BASIL, moisture: 26 }];
      const home = first.restart({ alerts }); await home.platform.start();
      expect(await home.alert()).toBe('open');
    });

    it('disappears when the alert is removed from the settings', async () => {
      const first = new Home({ alerts }); await first.platform.start();
      const home = first.restart(); await home.platform.start();
      expect(home.has('Basil', 'ContactSensor')).toBe(false);
      expect(await home.moisture()).toBe(40);
    });

    it('survives renaming the plant on the hub', async () => {
      const first = new Home({ alerts }); await first.platform.start();
      hub.plants = [{ ...BASIL, name: 'Kitchen herb', moisture: 10 }];
      await first.platform.poll();
      expect(await first.alert('Kitchen herb')).toBe('open');
      const home = first.restart({ alerts }); await home.platform.start();
      expect(await home.alert('Kitchen herb')).toBe('open');
      expect(home.log.filter((l) => l.startsWith('warn'))).toEqual([]);
    });

    it('starts fresh when an alert is removed and later set again', async () => {
      const first = new Home({ alerts }); await first.platform.start();
      await dryTo(first, 24);
      hub.plants = [{ ...BASIL, moisture: 26 }];
      const without = first.restart(); await without.platform.start();
      const home = without.restart({ alerts }); await home.platform.start();
      expect(await home.alert()).toBe('closed');
    });

    it('goes to the plant that has the name now', async () => {
      const home = new Home({ alerts }); await home.platform.start();
      hub.plants = [{ ...BASIL, name: 'Kitchen herb' }, { ...FICUS, name: 'Basil' }];
      await home.platform.poll();
      expect(home.has('Kitchen herb', 'ContactSensor')).toBe(false);
      expect(home.has('Basil', 'ContactSensor')).toBe(true);
    });

    it('says once when an alert matches no plant', async () => {
      const home = new Home({ alerts: [{ plant: 'Bazil', below: 25 }] });
      await home.platform.start(); await home.platform.poll();
      expect(home.log.filter((l) => l.includes('Bazil'))).toHaveLength(1);
      expect(home.log.find((l) => l.includes('Bazil'))).toContain('Basil');
    });
  });

  describe('hub', () => {
    it('does nothing without an address', async () => {
      const home = new Home({ host: '' }); await home.platform.start();
      expect(home.accessories).toEqual([]);
      expect(home.log).toHaveLength(1);
    });

    it('says once that the firmware is too old', async () => {
      delete hub.hub_id;
      const home = new Home(); await home.platform.start(); await home.platform.poll();
      expect(home.accessories).toEqual([]);
      expect(home.log.filter((l) => l.startsWith('error'))).toHaveLength(1);
    });

    it('keeps the plants when the hub is renamed or moves to another address', async () => {
      const first = new Home(); await first.platform.start();
      const home = first.restart({ host: `localhost:${(server.address() as AddressInfo).port}` });
      await home.platform.start();
      expect(home.accessories).toHaveLength(1);
    });

    it('keeps the old plants, without values, when another hub answers', async () => {
      const home = new Home(); await home.platform.start();
      hub = { hub_id: 'aaaaaaaaaaaa', version: '1.1.0', plants: [{ ...BASIL, name: 'Other' }] };
      for (let i = 0; i < 5; i++) await home.platform.poll();
      expect(home.accessories.map((a) => a.displayName).sort()).toEqual(['Basil', 'Other']);
      await expect(home.moisture('Basil')).rejects.toBeDefined();
      expect(await home.moisture('Other')).toBe(40);
      expect(home.log.filter((l) => l.startsWith('warn'))).toHaveLength(1);
    });
  });
}
