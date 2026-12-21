export interface PlantName { id: number; name: string }

/** The name the hub's own pages show: an unnamed plant is "Plant <number>". */
export function displayName(plant: PlantName): string {
  return plant.name.trim() || `Plant ${plant.id}`;
}

/** HomeKit names hold letters, numbers, spaces and simple punctuation, and
 *  start and end with a letter or number. */
export function homeKitName(name: string, fallback: string): string {
  return name
    .normalize('NFC')   // letter and accent as one character
    .replace(/[^\p{L}\p{N}\p{Zs}\u2019'&!._:;()/,-]/gu, '')
    .replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, '') || fallback;
}
