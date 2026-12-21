import type { API, Characteristic, CharacteristicValue, PlatformAccessory, Service, WithUUID } from 'homebridge';
import { isDry, type AlertConfig } from './alert.js';
import type { Plant } from './hubClient.js';
import { displayName, homeKitName } from './names.js';

/** What Homebridge stores with the accessory, so it survives a restart. */
export interface PlantContext {
  hubId: string;
  plantId: number;
  values: Partial<Record<Metric, number>>;   // the last known ones
  dry: boolean;
  alertPlant?: string;                       // the alert setting this plant is bound to
}

type Metric = 'moisture' | 'temp' | 'lux' | 'battery';
type ServiceType = typeof Service.HumiditySensor;   // any of the predefined services
type CharacteristicType = WithUUID<new () => Characteristic>;

/** One reading in Home: which service shows it, and how. */
interface Display {
  service: ServiceType;
  characteristic: CharacteristicType;
  label: string;
  value: () => CharacteristicValue;
}

const LOW_BATTERY = 20;
const clamp = (v: number, min: number, max: number) => Math.min(max, Math.max(min, v));

/** Shows one plant as a HomeKit accessory. */
export class PlantAccessory {
  private available = true;
  private readonly displays: Record<Metric, Display[]>;
  private readonly alertDisplay: Display;
  private readonly handled = new Set<Characteristic>();

  constructor(private readonly api: API, readonly accessory: PlatformAccessory<PlantContext>) {
    const S = api.hap.Service;
    const C = api.hap.Characteristic;
    const last = (metric: Metric) => this.context.values[metric] ?? 0;
    this.displays = {
      moisture: [{ service: S.HumiditySensor, characteristic: C.CurrentRelativeHumidity, label: 'moisture',
        value: () => clamp(last('moisture'), 0, 100) }],
      temp: [{ service: S.TemperatureSensor, characteristic: C.CurrentTemperature, label: 'temperature',
        value: () => clamp(last('temp'), -270, 100) }],
      lux: [{ service: S.LightSensor, characteristic: C.CurrentAmbientLightLevel, label: 'light',
        value: () => clamp(last('lux'), 0.0001, 100_000) }],
      battery: [
        { service: S.Battery, characteristic: C.BatteryLevel, label: 'battery',
          value: () => clamp(last('battery'), 0, 100) },
        { service: S.Battery, characteristic: C.StatusLowBattery, label: 'battery',
          value: () => (last('battery') < LOW_BATTERY ? 1 : 0) },
      ],
    };
    this.alertDisplay = { service: S.ContactSensor, characteristic: C.ContactSensorState, label: 'needs water',
      value: () => (this.context.dry ? 1 : 0) };   // 1 = open
    this.show();
  }

  get context(): PlantContext { return this.accessory.context; }

  update(plant: Plant, alert: AlertConfig | undefined, hubVersion: string): void {
    this.rename(homeKitName(displayName(plant), `Plant ${plant.id}`));
    this.describe(hubVersion);

    const { values } = this.context;
    for (const metric of Object.keys(this.displays) as Metric[]) {
      const value = plant[metric];
      if (value !== null) values[metric] = value;
    }
    this.context.alertPlant = alert?.plant;
    if (!alert) this.context.dry = false;
    else if (!plant.stale && plant.moisture !== null) {
      this.context.dry = isDry(this.context.dry, plant.moisture, alert.below);
    }
    this.available = !plant.stale;
    this.show();
  }

  /** Home shows "No Response" until the next update(). */
  setUnavailable(): void {
    this.available = false;
    this.show();
  }

  private show(): void {
    const { values, alertPlant } = this.context;
    for (const metric of Object.keys(this.displays) as Metric[]) {
      if (values[metric] !== undefined) this.displays[metric].forEach((d) => this.showOne(d));
    }
    if (alertPlant !== undefined && values.moisture !== undefined) {
      this.showOne(this.alertDisplay);
    } else {
      const old = this.accessory.getService(this.alertDisplay.service);
      if (old) this.accessory.removeService(old);
    }
  }

  private showOne(display: Display): void {
    const service = this.accessory.getService(display.service) ?? this.addService(display);
    const characteristic = service.getCharacteristic(display.characteristic)!;
    if (!this.handled.has(characteristic)) {
      this.handled.add(characteristic);
      characteristic.onGet(() => {
        if (!this.available) throw this.noResponse();
        return display.value();
      });
    }
    characteristic.updateValue(this.available ? display.value() : this.noResponse());
  }

  private addService({ service: type, label }: Display): Service {
    const { ConfiguredName } = this.api.hap.Characteristic;
    const name = `${this.accessory.displayName} ${label}`;
    const service = this.accessory.addService(new type(name));
    // Without this, Home names every sensor after the accessory.
    service.addOptionalCharacteristic(ConfiguredName);
    service.setCharacteristic(ConfiguredName, name);
    return service;
  }

  private noResponse(): Error {
    const { HapStatusError, HAPStatus } = this.api.hap;
    return new HapStatusError(HAPStatus.SERVICE_COMMUNICATION_FAILURE);
  }

  /** Follows a rename on the hub, but leaves names alone that were changed in Home. */
  private rename(name: string): void {
    const old = this.accessory.displayName;
    if (name === old) return;
    const { ConfiguredName } = this.api.hap.Characteristic;
    for (const { service: type, label } of [...Object.values(this.displays).flat(), this.alertDisplay]) {
      const configured = this.accessory.getService(type)?.getCharacteristic(ConfiguredName);
      if (configured?.value === `${old} ${label}`) configured.updateValue(`${name} ${label}`);
    }
    if (typeof this.accessory.updateDisplayName === 'function') this.accessory.updateDisplayName(name);
    else (this.accessory as { displayName: string }).displayName = name;   // Homebridge 1.x
    this.api.updatePlatformAccessories([this.accessory]);
  }

  private describe(hubVersion: string): void {
    const { Service: S, Characteristic: C } = this.api.hap;
    this.accessory.getService(S.AccessoryInformation)!
      .updateCharacteristic(C.Name, this.accessory.displayName)
      .updateCharacteristic(C.Manufacturer, 'PlantHub')
      .updateCharacteristic(C.Model, 'Plant')
      .updateCharacteristic(C.SerialNumber, `${this.context.hubId}-${this.context.plantId}`)
      .updateCharacteristic(C.FirmwareRevision, /^\d+(\.\d+){0,2}/.exec(hubVersion)?.[0] ?? '0');
  }
}
