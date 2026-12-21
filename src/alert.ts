import { displayName, type PlantName } from './names.js';

/** "Tell me when this plant drops below this moisture." */
export interface AlertConfig { plant: string; below: number }

/** How far above the limit the soil must get before the alert ends. */
const CLEAR_MARGIN = 3;

/** The alert set for a plant, by name first, then by number. */
export function alertFor(alerts: AlertConfig[], plant: PlantName): AlertConfig | undefined {
  const name = displayName(plant).toLowerCase();
  return alerts.find((a) => a.plant.toLowerCase() === name)
    ?? alerts.find((a) => a.plant === String(plant.id));
}

export function isDry(wasDry: boolean, moisture: number, below: number): boolean {
  return moisture < (wasDry ? below + CLEAR_MARGIN : below);
}
