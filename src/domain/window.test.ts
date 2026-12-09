import { describe, expect, it } from 'vitest';
import { planWindowClose, planWindowOpen } from './window.js';

describe('planWindowOpen', () => {
  it('turns a radiator off', () => {
    expect(planWindowOpen({ programmeOn: false })).toEqual([{ kind: 'set-mode', mode: 'off' }]);
  });

  it('stops the programme first, or it would turn the radiator back on', () => {
    expect(planWindowOpen({ programmeOn: true })).toEqual([
      { kind: 'set-programme', on: false },
      { kind: 'set-mode', mode: 'off' },
    ]);
  });
});

describe('planWindowClose', () => {
  it.each(['comfort', 'eco', 'frost', 'off'] as const)('puts %s back', (mode) => {
    expect(planWindowClose({ mode, programmeOn: false })).toEqual([{ kind: 'set-mode', mode }]);
  });

  it('puts the mode back, then restarts the programme if it was running', () => {
    expect(planWindowClose({ mode: 'eco', programmeOn: true })).toEqual([
      { kind: 'set-mode', mode: 'eco' },
      { kind: 'set-programme', on: true },
    ]);
  });

  it('only restarts the programme when the mode was never known', () => {
    expect(planWindowClose({ mode: null, programmeOn: true })).toEqual([
      { kind: 'set-programme', on: true },
    ]);
    expect(planWindowClose({ mode: null, programmeOn: false })).toEqual([]);
  });
});
