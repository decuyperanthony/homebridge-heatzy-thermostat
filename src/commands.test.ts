import { describe, expect, it, vi } from 'vitest';
import { manualClock, salon } from '../test/helpers.js';
import { runCommands } from './commands.js';
import { DeviceStore } from './device-store.js';
import type { Command } from './domain/homekit.js';
import { HeatzyError } from './heatzy/errors.js';
import { err, ok } from './result.js';

const stopProgramme: Command = { kind: 'set-programme', on: false };
const comfort: Command = { kind: 'set-mode', mode: 'comfort' };

const setup = () => {
  const store = new DeviceStore({ staleAfterMs: 300_000, now: manualClock().now });
  store.track(salon);
  store.recordReading('did-salon', { mode: 'eco', programmeOn: true });
  return store;
};

describe('runCommands', () => {
  it('sends the commands in order and records them', async () => {
    const store = setup();
    const send = vi.fn().mockResolvedValue(ok(undefined));

    const result = await runCommands({
      client: { send },
      store,
      did: 'did-salon',
      commands: [stopProgramme, comfort],
    });

    expect(result.ok).toBe(true);
    expect(send.mock.calls).toEqual([
      [{ did: 'did-salon', command: stopProgramme }],
      [{ did: 'did-salon', command: comfort }],
    ]);
    expect(store.read('did-salon')).toEqual({ mode: 'comfort', programmeOn: false });
  });

  it('stops at the first failure and keeps what already went through', async () => {
    const store = setup();
    const failure = new HeatzyError({ kind: 'network', message: 'offline' });
    const send = vi.fn().mockResolvedValueOnce(ok(undefined)).mockResolvedValue(err(failure));

    const result = await runCommands({
      client: { send },
      store,
      did: 'did-salon',
      commands: [stopProgramme, comfort],
    });

    expect(result).toEqual({ ok: false, error: failure });
    expect(store.read('did-salon')).toEqual({ mode: 'eco', programmeOn: false });
  });

  it('pauses polling for the module while it runs', async () => {
    const store = setup();
    const send = vi.fn().mockResolvedValue(ok(undefined));

    await runCommands({ client: { send }, store, did: 'did-salon', commands: [] });

    expect(store.isBusy('did-salon')).toBe(true);
  });
});
