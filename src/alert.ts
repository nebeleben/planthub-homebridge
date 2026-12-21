import { displayName, type PlantName } from './names.js';

/** "Tell me when this plant drops below this moisture." */
export interface AlertConfig { plant: string; below: number }

/** How far above the limit the soil must get before the alert ends. */
const CLEAR_MARGIN = 3;

const isNamed = (alert: AlertConfig, plant: PlantName) =>
  alert.plant.toLowerCase() === displayName(plant).toLowerCase();

/** The alert set for a plant: by its name, or by its number unless one of the
 *  hub's plants has that number as its name. */
export function alertFor(alerts: AlertConfig[], plant: PlantName, all: PlantName[]): AlertConfig | undefined {
  return alerts.find((a) => isNamed(a, plant))
    ?? alerts.find((a) => a.plant === String(plant.id) && !all.some((p) => isNamed(a, p)));
}

export function isDry(wasDry: boolean, moisture: number, below: number): boolean {
  return moisture < (wasDry ? below + CLEAR_MARGIN : below);
}
