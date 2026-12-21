import type { API, DynamicPlatformPlugin, Logging, PlatformAccessory, PlatformConfig } from 'homebridge';
import { alertFor, type AlertConfig } from './alert.js';
import { validateConfig, type Config } from './config.js';
import { HubClient, HubError, type HubReading, type Plant } from './hubClient.js';
import { displayName, homeKitName } from './names.js';
import { PlantAccessory, type PlantContext } from './plantAccessory.js';
import { PlantTracker } from './plantTracker.js';
import { PLATFORM_NAME, PLUGIN_NAME } from './settings.js';

export class PlantHubPlatform implements DynamicPlatformPlugin {
  private readonly config: Config | null;
  private readonly plants = new Map<string, PlantAccessory>();   // by accessory UUID
  private readonly warnedAlerts = new Set<string>();
  private client?: HubClient;
  private hubId?: string;             // the hub that answered last
  private tracker = new PlantTracker([]);
  private lastProblem?: string;       // the kind already logged
  private readonly brokenPlants = new Set<number>();             // already logged
  private timer?: NodeJS.Timeout;
  private stopped = false;

  constructor(private readonly log: Logging, config: PlatformConfig, private readonly api: API) {
    this.config = validateConfig(config, (m) => this.log.warn(m));
    api.on('didFinishLaunching', () => void this.start());
    api.on('shutdown', () => { this.stopped = true; clearTimeout(this.timer); });
  }

  /** Homebridge hands over each accessory it remembers from the last run. */
  configureAccessory(accessory: PlatformAccessory): void {
    const plant = new PlantAccessory(this.api, accessory as PlatformAccessory<PlantContext>);
    this.plants.set(accessory.UUID, plant);
  }

  async start(): Promise<void> {
    if (!this.config) {
      this.log.info('No hub address set. Enter it in the plugin settings to see your plants.');
      return;
    }
    this.client = new HubClient(this.config.host, this.config.port);
    await this.pollForever(this.config.pollIntervalMs);
  }

  private async pollForever(intervalMs: number): Promise<void> {
    await this.poll();
    if (!this.stopped) this.timer = setTimeout(() => void this.pollForever(intervalMs), intervalMs);
  }

  /** Asks the hub once. Never throws. */
  async poll(): Promise<void> {
    try {
      this.onReading(await this.client!.read());
    } catch (e) {
      this.onFailure(e);
    }
  }

  private onReading(reading: HubReading): void {
    if (reading.hubId !== this.hubId) this.switchHub(reading.hubId);
    if (reading.plants.length === 0 && [...this.plants.values()].some((p) => p.context.hubId === this.hubId)) {
      // Looks the same as a hub that can't read its storage, so nothing gets removed.
      throw new HubError('empty', 'it lists no plants any more. If you deleted the last one on purpose, remove it '
        + 'from the cached accessories in the Homebridge settings');
    }
    if (this.lastProblem) this.log.info('The hub answers again.');
    this.lastProblem = undefined;

    const removed = this.tracker.onReading(reading.plants.map((p) => p.id));
    removed.forEach((id) => this.remove(id));

    for (const plant of reading.plants) this.showPlant(plant, reading);
    this.warnUnusedAlerts(reading.plants);
  }

  /** A problem with one plant must not stop the others. */
  private showPlant(plant: Plant, reading: HubReading): void {
    const known = this.plants.get(this.uuid(plant.id));
    try {
      const accessory = known ?? this.create(plant);
      if (!accessory) return;
      const changed = accessory.update(plant, this.alertOf(plant, accessory, reading.plants), reading.version);
      if (!known) this.register(accessory);   // complete, as Homebridge saves it right away
      else if (changed) this.api.updatePlatformAccessories([accessory.accessory]);
      this.brokenPlants.delete(plant.id);
    } catch (e) {
      known?.setUnavailable();
      if (!this.brokenPlants.has(plant.id)) this.log.error(`Can't show ${displayName(plant)}: ${String(e)}`);
      this.brokenPlants.add(plant.id);
    }
  }

  private onFailure(e: unknown): void {
    const problem = e instanceof Error ? e.message : String(e);
    if (this.tracker.onFailure()) {
      this.plants.forEach((p) => p.setUnavailable());
      const kind = e instanceof HubError ? e.kind : 'internal';
      if (kind !== this.lastProblem) {
        const level = kind === 'unreachable' ? 'warn' : 'error';
        this.log[level](`Can't read the hub at ${this.config!.host}: ${problem}`);
        this.lastProblem = kind;
      }
    } else {
      this.log.debug(`poll failed: ${problem}`);
    }
  }

  private switchHub(hubId: string): void {
    this.hubId = hubId;
    const all = [...this.plants.values()];
    const others = all.filter((p) => p.context.hubId !== hubId);
    this.tracker = new PlantTracker(all.filter((p) => p.context.hubId === hubId).map((p) => p.context.plantId));
    if (others.length === 0) return;
    others.forEach((p) => p.setUnavailable());
    // Not removed: the router may just have given this address to another hub.
    this.log.warn(`A different hub (${hubId}) answers at ${this.config!.host}. These plants belong to another one and `
      + `show "No Response": ${others.map((p) => p.accessory.displayName).join(', ')}. If you replaced the hub, `
      + 'remove them from the cached accessories in the Homebridge settings.');
  }

  private uuid(plantId: number): string {
    return this.api.hap.uuid.generate(`${this.hubId}:${plantId}`);
  }

  /** Undefined while the plant has no values: there would be nothing to show. */
  private create(plant: Plant): PlantAccessory | undefined {
    if ([plant.moisture, plant.temp, plant.lux, plant.battery].every((v) => v === null)) return undefined;
    const name = homeKitName(displayName(plant), `Plant ${plant.id}`);
    const accessory = new this.api.platformAccessory<PlantContext>(name, this.uuid(plant.id));
    accessory.context = { hubId: this.hubId!, plantId: plant.id, values: {}, dry: false };
    return new PlantAccessory(this.api, accessory);
  }

  private register(plant: PlantAccessory): void {
    this.api.registerPlatformAccessories(PLUGIN_NAME, PLATFORM_NAME, [plant.accessory]);
    this.plants.set(plant.accessory.UUID, plant);
    this.log.info(`Added ${plant.accessory.displayName}`);
  }

  private remove(plantId: number): void {
    const plant = this.plants.get(this.uuid(plantId));
    if (!plant) return;
    this.log.info(`Removing ${plant.accessory.displayName}: it was deleted on the hub`);
    this.api.unregisterPlatformAccessories(PLUGIN_NAME, PLATFORM_NAME, [plant.accessory]);
    this.plants.delete(plant.accessory.UUID);
  }

  /** The plant's alert. One set by name keeps working after a rename on the
   *  hub, as long as no other plant has the old name. */
  private alertOf(plant: Plant, accessory: PlantAccessory, all: Plant[]): AlertConfig | undefined {
    const bound = accessory.context.alertPlant;
    return alertFor(this.config!.alerts, plant, all)
      ?? this.config!.alerts.find((a) => a.plant === bound && !all.some((p) => alertFor([a], p, all)));
  }

  private warnUnusedAlerts(all: Plant[]): void {
    for (const alert of this.config!.alerts) {
      const used = all.some((p) => alertFor([alert], p, all))
        || [...this.plants.values()].some((p) => p.context.alertPlant === alert.plant);
      if (used || this.warnedAlerts.has(alert.plant)) continue;
      this.warnedAlerts.add(alert.plant);
      this.log.warn(`The alert for "${alert.plant}" matches no plant. The hub has: ${all.map(displayName).join(', ') || 'none'}`);
    }
  }
}
