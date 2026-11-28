import type { PilotMode } from '../domain/pilot-mode.js';

/**
 * Mode strings of the Heatzy API. Pilote V2 and later read and write these strings; writing the
 * numeric values instead is answered 200 but ignored by Pilote_Soc modules.
 */
const TO_WIRE = {
  comfort: 'cft',
  'comfort-1': 'cft1',
  'comfort-2': 'cft2',
  eco: 'eco',
  frost: 'fro',
  off: 'stop',
} as const satisfies Record<PilotMode, string>;

export type WireMode = (typeof TO_WIRE)[PilotMode];

/** A Map, not an object literal, so that "constructor" or "toString" are not found as modes. */
const FROM_WIRE: ReadonlyMap<string, PilotMode> = new Map([
  ['cft', 'comfort'],
  ['cft1', 'comfort-1'],
  ['cft2', 'comfort-2'],
  ['eco', 'eco'],
  ['fro', 'frost'],
  ['stop', 'off'],
  // Some firmwares answer with the numeric value of the mode.
  ['0', 'comfort'],
  ['1', 'eco'],
  ['2', 'frost'],
  ['3', 'off'],
  ['4', 'comfort-1'],
  ['5', 'comfort-2'],
]);

export const pilotModeToWire = (mode: PilotMode): WireMode => TO_WIRE[mode];

/** The mode read from a module, or null when unknown (for example a Pilote V1). */
export const pilotModeFromWire = (value: string | number | null | undefined): PilotMode | null =>
  value === null || value === undefined ? null : (FROM_WIRE.get(String(value)) ?? null);
