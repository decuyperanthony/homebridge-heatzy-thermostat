import { describe, expect, it } from 'vitest';
import { nominalTemperature, type PilotMode } from './pilot-mode.js';

describe('nominalTemperature', () => {
  it.each<[PilotMode | null, number]>([
    ['comfort', 19],
    ['comfort-1', 18],
    ['comfort-2', 17],
    ['eco', 15.5],
    ['frost', 7],
    ['off', 10],
    [null, 10],
  ])('shows %s as %d °C when Confort is 19 °C', (mode, expected) => {
    expect(nominalTemperature({ mode, comfortTemperature: 19 })).toBe(expected);
  });

  it('follows the Confort temperature from the settings', () => {
    expect(nominalTemperature({ mode: 'eco', comfortTemperature: 21 })).toBe(17.5);
  });
});
