import { describe, expect, it } from 'vitest';
import {
  currentStateFor,
  HeatingCooling,
  isTargetState,
  planFrostChange,
  planTargetChange,
  targetStateFor,
} from './homekit.js';

const { OFF, HEAT, COOL, AUTO } = HeatingCooling;

describe('HomeKit state of a module', () => {
  it.each([
    ['comfort', HEAT],
    ['comfort-1', HEAT],
    ['comfort-2', HEAT],
    ['eco', COOL],
    ['frost', OFF],
    ['off', OFF],
    [null, OFF],
  ] as const)('shows %s as current state %d', (mode, expected) => {
    expect(currentStateFor(mode)).toBe(expected);
  });

  it('shows Auto while the Heatzy programme runs, whatever the mode', () => {
    expect(targetStateFor({ mode: 'eco', programmeOn: true })).toBe(AUTO);
    expect(targetStateFor({ mode: 'eco', programmeOn: false })).toBe(COOL);
  });

  it('accepts only the four HomeKit target values', () => {
    expect([0, 1, 2, 3].every(isTargetState)).toBe(true);
    expect([4, -1, '1', null].some(isTargetState)).toBe(false);
  });
});

describe('planTargetChange', () => {
  it.each([
    [HEAT, 'comfort'],
    [COOL, 'eco'],
    [OFF, 'off'],
  ] as const)('sends target %d as the single mode %s', (target, mode) => {
    expect(planTargetChange({ target, programmeOn: false })).toEqual([{ kind: 'set-mode', mode }]);
  });

  it('stops a running programme in its own write before the mode', () => {
    expect(planTargetChange({ target: HEAT, programmeOn: true })).toEqual([
      { kind: 'set-programme', on: false },
      { kind: 'set-mode', mode: 'comfort' },
    ]);
  });

  it('only starts the programme for Auto', () => {
    expect(planTargetChange({ target: AUTO, programmeOn: false })).toEqual([
      { kind: 'set-programme', on: true },
    ]);
  });
});

describe('planFrostChange', () => {
  it('switches to frost protection, and back to Eco', () => {
    expect(planFrostChange({ on: true, programmeOn: false })).toEqual([
      { kind: 'set-mode', mode: 'frost' },
    ]);
    expect(planFrostChange({ on: false, programmeOn: false })).toEqual([
      { kind: 'set-mode', mode: 'eco' },
    ]);
  });

  it('stops a running programme first', () => {
    expect(planFrostChange({ on: true, programmeOn: true })).toEqual([
      { kind: 'set-programme', on: false },
      { kind: 'set-mode', mode: 'frost' },
    ]);
  });
});
