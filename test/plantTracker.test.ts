import { describe, expect, it } from 'vitest';
import { PlantTracker } from '../src/plantTracker.js';

describe('PlantTracker', () => {
  it('reports a plant as removed after it was missing 3 times in a row', () => {
    const t = new PlantTracker([1, 2]);
    expect(t.onReading([1])).toEqual([]);
    expect(t.onReading([1])).toEqual([]);
    expect(t.onReading([1])).toEqual([2]);
    expect(t.onReading([1])).toEqual([]);
  });

  it('starts over when the plant is back in between', () => {
    const t = new PlantTracker([1]);
    t.onReading([]); t.onReading([]); t.onReading([1]);
    expect(t.onReading([])).toEqual([]);
    expect(t.onReading([])).toEqual([]);
    expect(t.onReading([])).toEqual([1]);
  });

  it('never removes a plant because the hub is offline', () => {
    const t = new PlantTracker([1]);
    for (let i = 0; i < 20; i++) t.onFailure();
    expect(t.onReading([])).toEqual([]);
  });

  it('is unreachable after 3 failed polls in a row', () => {
    const t = new PlantTracker([]);
    t.onReading([1]);
    expect([t.onFailure(), t.onFailure(), t.onFailure()]).toEqual([false, false, true]);
    t.onReading([1]);
    expect(t.onFailure()).toBe(false);
  });

  it('is unreachable at once if the first poll after a start fails', () => {
    expect(new PlantTracker([1]).onFailure()).toBe(true);
  });
});
