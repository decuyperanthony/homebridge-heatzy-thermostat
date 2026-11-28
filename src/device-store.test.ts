import { beforeEach, describe, expect, it } from 'vitest';
import { manualClock, salon } from '../test/helpers.js';
import { DeviceStore } from './device-store.js';

const STALE_AFTER_MS = 5 * 60_000;

let clock: ReturnType<typeof manualClock>;
let store: DeviceStore;

beforeEach(() => {
  clock = manualClock();
  store = new DeviceStore({ staleAfterMs: STALE_AFTER_MS, now: clock.now });
  store.track(salon);
});

describe('DeviceStore', () => {
  it('has nothing to show before the first reading', () => {
    expect(store.read('did-salon')).toBeNull();
    store.recordReading('did-unknown', { mode: 'eco', programmeOn: false });
    expect(store.read('did-unknown')).toBeNull();
  });

  it('shows a reading until it is too old to trust', () => {
    store.recordReading('did-salon', { mode: 'eco', programmeOn: false });
    clock.advance(STALE_AFTER_MS);
    expect(store.read('did-salon')).toEqual({ mode: 'eco', programmeOn: false });

    clock.advance(1);
    expect(store.read('did-salon')).toBeNull();
  });

  it('still knows the last state after it went stale', () => {
    expect(store.lastKnown('did-salon')).toBeNull();
    store.recordReading('did-salon', { mode: 'eco', programmeOn: true });
    clock.advance(10 * STALE_AFTER_MS);

    expect(store.read('did-salon')).toBeNull();
    expect(store.lastKnown('did-salon')).toEqual({ mode: 'eco', programmeOn: true });
  });

  it('applies accepted commands to the snapshot', () => {
    store.recordCommand('did-salon', { kind: 'set-programme', on: true });
    store.recordCommand('did-salon', { kind: 'set-mode', mode: 'frost' });

    expect(store.read('did-salon')).toEqual({ mode: 'frost', programmeOn: true });
  });

  it('drops a reading that arrives while a command runs, but counts it as a sign of life', () => {
    store.recordCommand('did-salon', { kind: 'set-mode', mode: 'comfort' });
    clock.advance(10_000);
    store.recordReading('did-salon', { mode: 'eco', programmeOn: false });
    expect(store.read('did-salon')).toEqual({ mode: 'comfort', programmeOn: false });

    clock.advance(STALE_AFTER_MS); // fresh for 5 minutes from the reading, not from the command
    expect(store.read('did-salon')).not.toBeNull();
  });

  it('stays busy for 15 seconds after a command starts', () => {
    store.beginAction('did-salon');
    clock.advance(14_999);
    expect(store.isBusy('did-salon')).toBe(true);

    clock.advance(1);
    expect(store.isBusy('did-salon')).toBe(false);
  });

  it('keeps the state when a module is discovered again, and drops it when forgotten', () => {
    store.recordReading('did-salon', { mode: 'eco', programmeOn: false });
    store.track({ ...salon, name: 'Living room' });

    expect(store.read('did-salon')).toEqual({ mode: 'eco', programmeOn: false });
    expect(store.devices()).toEqual([{ ...salon, name: 'Living room' }]);

    store.forget('did-salon');
    expect(store.devices()).toEqual([]);
  });
});
