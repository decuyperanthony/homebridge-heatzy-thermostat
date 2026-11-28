import { describe, expect, it } from 'vitest';
import type { PilotMode } from '../domain/pilot-mode.js';
import { pilotModeFromWire, pilotModeToWire } from './wire.js';

const MODES: readonly PilotMode[] = ['comfort', 'comfort-1', 'comfort-2', 'eco', 'frost', 'off'];

describe('Heatzy wire modes', () => {
  it.each(MODES)('round-trips %s', (mode) => {
    expect(pilotModeFromWire(pilotModeToWire(mode))).toBe(mode);
  });

  it('writes the strings Pilote V2 and later expect', () => {
    expect(MODES.map(pilotModeToWire)).toEqual(['cft', 'cft1', 'cft2', 'eco', 'fro', 'stop']);
  });

  it.each([
    [0, 'comfort'],
    [1, 'eco'],
    [2, 'frost'],
    [3, 'off'],
    ['1', 'eco'],
  ] as const)('understands the numeric answer %j of some firmwares', (value, mode) => {
    expect(pilotModeFromWire(value)).toBe(mode);
  });

  it.each([null, undefined, 'turbo', 9, 'constructor', 'toString'])(
    'reports %j as unknown',
    (value) => {
      expect(pilotModeFromWire(value)).toBeNull();
    },
  );
});
