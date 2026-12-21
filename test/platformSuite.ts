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
    private disk: unknown[] = [];   // Homebridge saves on each of the three calls below
    readonly platform: PlantHubPlatform;

    constructor(config: Record<string, unknown> = {}, cached: PlatformAccessory[] = []) {
      const on = this.api.on.bind(this.api) as unknown as (e: string, f: (a: PlatformAccessory[]) => void) => void;
      on('registerPlatformAccessories', (a) => { this.accessories.push(...a); this.save(); });
      on('unregisterPlatformAccessories', (a) => {
        a.forEach((x) => this.accessories.splice(this.accessories.indexOf(x), 1)); this.save();
      });
      on('updatePlatformAccessories', () => this.save());
      const write = (level: string) => (m: string) => { if (level !== 'debug') this.log.push(`${level}: ${m}`); };
      const log = { info: write('info'), warn: write('warn'), error: write('error'), debug: write('debug') } as unknown as Logging;
      const address = `127.0.0.1:${(server.address() as AddressInfo).port}`;
      this.platform = new PlantHubPlatform(log, { platform: 'PlantHub', host: address, ...config }, this.api);
      for (const a of cached) { this.accessories.push(a); this.platform.configureAccessory(a); }
      this.save();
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

    private save() {
      const Accessory = this.api.platformAccessory;
      this.disk = this.accessories.map((a) => JSON.parse(JSON.stringify(Accessory.serialize(a))));
    }

    /** Homebridge restarts: accessories go through its cache file and come back. */
    restart(config: Record<string, unknown> = {}): Home {
      this.save();
      return this.powerCut(config);
    }

    /** Like restart(), but nothing gets saved on the way out. */
    powerCut(config: Record<string, unknown> = {}): Home {
      this.api.signalShutdown();
      return new Home(config, this.disk.map((d) => this.api.platformAccessory.deserialize(d as never) as PlatformAccessory));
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

    it('keeps the labels right when a plant is renamed before and after a restart', async () => {
      const first = new Home(); await first.platform.start();
      hub.plants = [{ ...BASIL, name: 'Thyme' }]; await first.platform.poll();
      const home = first.restart();
      hub.plants = [{ ...BASIL, name: 'Mint' }]; await home.platform.start();
      const { Service, Characteristic } = home.api.hap;
      expect(home.plant('Mint').getService(Service.HumiditySensor)!.getCharacteristic(Characteristic.ConfiguredName).value)
        .toBe('Mint moisture');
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

  describe('after a power cut', () => {
    // A sensor that comes back as a new one loses its automations in Home.
    it('all sensors are still there before the first poll', async () => {
      const alerts = [{ plant: 'Basil', below: 25 }];
      const first = new Home({ alerts }); await first.platform.start();
      expect(first.powerCut({ alerts }).has('Basil', 'HumiditySensor')).toBe(true);
      hub.plants = [{ ...BASIL, battery: 80 }]; await first.platform.poll();
      const home = first.powerCut({ alerts });
      expect(home.has('Basil', 'Battery')).toBe(true);
      expect(home.has('Basil', 'ContactSensor')).toBe(true);
    });

    it('a dry plant is still dry', async () => {
      const alerts = [{ plant: 'Basil', below: 25 }];
      const first = new Home({ alerts }); await first.platform.start();
      hub.plants = [{ ...BASIL, moisture: 24 }]; await first.platform.poll();
      hub.plants = [{ ...BASIL, moisture: 26 }];
      const home = first.powerCut({ alerts }); await home.platform.start();
      expect(await home.alert()).toBe('open');
    });

    it('but values alone are not saved every minute, to spare SD cards', async () => {
      const home = new Home(); await home.platform.start();
      let saves = 0;
      (home.api as unknown as { on(e: string, f: () => void): void }).on('updatePlatformAccessories', () => saves++);
      hub.plants = [{ ...BASIL, moisture: 41, temp: 20 }]; await home.platform.poll();
      expect(saves).toBe(0);
    });
  });

  describe('No Response instead of old numbers', () => {
    it.each(['', 'my hub'])('when the hub address is "%s"', async (host) => {
      const first = new Home(); await first.platform.start();
      const home = first.restart({ host }); await home.platform.start();
      await expect(home.moisture()).rejects.toBeDefined();
    });

    it('after a start, until the hub has answered', async () => {
      const first = new Home(); await first.platform.start();
      const home = first.restart();
      await expect(home.moisture()).rejects.toBeDefined();
      await home.platform.start();
      expect(await home.moisture()).toBe(40);
    });

    it('for all plants, without removing them, when the hub suddenly lists none', async () => {
      const home = new Home(); await home.platform.start();
      hub.plants = [];
      for (let i = 0; i < 6; i++) await home.platform.poll();
      expect(home.accessories).toHaveLength(1);
      await expect(home.moisture()).rejects.toBeDefined();
      expect(home.log.filter((l) => l.startsWith('error'))).toHaveLength(1);
    });

    it('for a plant that fails, while the others go on', async () => {
      hub.plants = [BASIL, FICUS];
      const home = new Home(); await home.platform.start();
      const { Service } = home.api.hap;
      const broken = home.plant('Basil'); const getService = broken.getService.bind(broken);
      let fail = true;
      broken.getService = ((s: never) => { if (fail && (s as unknown) === Service.AccessoryInformation) throw new Error('boom'); return getService(s); }) as never;
      hub.plants = [BASIL, { ...FICUS, moisture: 5 }];
      await home.platform.poll(); await home.platform.poll();
      expect(await home.moisture('Ficus')).toBe(5);
      await expect(home.moisture('Basil')).rejects.toBeDefined();
      expect(home.log.filter((l) => l.includes('boom'))).toHaveLength(1);
      fail = false; await home.platform.poll();
      expect(await home.moisture('Basil')).toBe(40);
    });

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

    it('uses a changed limit right away', async () => {
      const first = new Home({ alerts: [{ plant: 'Basil', below: 45 }] }); await first.platform.start();
      expect(await first.alert()).toBe('open');                              // 40 %
      const home = first.restart({ alerts: [{ plant: 'Basil', below: 38 }] }); await home.platform.start();
      expect(await home.alert()).toBe('closed');
    });

    it('for "3" goes to the plant named 3, not also to number 3', async () => {
      hub.plants = [{ ...BASIL, name: '3' }, { ...FICUS, id: 3 }];
      const home = new Home({ alerts: [{ plant: '3', below: 25 }] }); await home.platform.start();
      expect(home.has('3', 'ContactSensor')).toBe(true);
      expect(home.has('Ficus', 'ContactSensor')).toBe(false);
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
