/** How many polls in a row it takes to believe that a plant or the hub is gone. */
const POLLS_TO_BELIEVE = 3;

/** Decides when a plant was deleted and when the hub counts as unreachable. */
export class PlantTracker {
  private readonly missing = new Map<number, number>();   // plant -> polls in a row without it
  private failures = POLLS_TO_BELIEVE - 1;                // until the first answer, one failure is enough

  constructor(known: Iterable<number>) {
    for (const id of known) this.missing.set(id, 0);
  }

  /** The hub answered with these plants. Returns those that are now gone. */
  onReading(present: number[]): number[] {
    this.failures = 0;
    for (const id of present) this.missing.set(id, 0);
    const removed: number[] = [];
    for (const [id, count] of this.missing) {
      if (present.includes(id)) continue;
      if (count + 1 >= POLLS_TO_BELIEVE) { removed.push(id); this.missing.delete(id); }
      else this.missing.set(id, count + 1);
    }
    return removed;
  }

  /** The hub didn't answer. Returns whether it counts as unreachable now. */
  onFailure(): boolean {
    this.failures++;
    return this.failures >= POLLS_TO_BELIEVE;
  }
}
