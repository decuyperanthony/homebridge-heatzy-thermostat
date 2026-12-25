import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { chambre, fakeLog, salon } from '../test/helpers.js';
import { DeviceStore } from './device-store.js';
import type { DeviceReading } from './heatzy/client.js';
import { HeatzyError } from './heatzy/errors.js';
import { nextPollDelay, Poller } from './poller.js';
import { err, ok, type Result } from './result.js';

const INTERVAL_MS = 60_000;
const eco: DeviceReading = { mode: 'eco', rawMode: 'eco', programmeOn: false };
const outage = new HeatzyError({ kind: 'http', message: 'HTTP 503', status: 503 });

type GetReading = (did: string) => Promise<Result<DeviceReading, HeatzyError>>;

const setup = (getReading: GetReading) => {
  const store = new DeviceStore({ staleAfterMs: 300_000 });
  store.track(salon);
  store.track(chambre);
  const log = fakeLog();
  const onUpdate = vi.fn();
  const client = { getReading: vi.fn(getReading) };
  const poller = new Poller({ client, store, intervalMs: INTERVAL_MS, log, onUpdate });
  return { store, log, onUpdate, client, poller };
};

describe('nextPollDelay', () => {
  it.each([
    [0, 60_000],
    [1, 120_000],
    [2, 120_000],
    [3, 120_000],
    [4, 120_000],
    [9, 120_000],
  ])('waits after %d failed rounds: %d ms', (failedRounds, expected) => {
    expect(nextPollDelay({ intervalMs: INTERVAL_MS, failedRounds })).toBe(expected);
  });

  it('never polls faster than the configured interval', () => {
    expect(nextPollDelay({ intervalMs: 900_000, failedRounds: 3 })).toBe(900_000);
  });
});

describe('Poller mode log', () => {
  it('logs the first mode, then only changes', async () => {
    let mode: DeviceReading = eco;
    const { log, poller } = setup(() => Promise.resolve(ok(mode)));

    await poller.pollOnce();
    await poller.pollOnce();
    mode = { mode: 'comfort', rawMode: 'cft', programmeOn: false };
    await poller.pollOnce();

    const lines = vi.mocked(log.info).mock.calls.map(([line]) => line);
    expect(lines.filter((line) => line.includes('"Salon"'))).toEqual([
      'Mode of "Salon": eco',
      'Mode of "Salon": eco -> comfort',
    ]);
  });
});

describe('Poller.pollOnce', () => {
  it('records each reading and tells the accessory', async () => {
    const { store, onUpdate, poller } = setup(() => Promise.resolve(ok(eco)));

    expect(await poller.pollOnce()).toEqual({ succeeded: 2, failed: 0 });
    expect(store.read('did-salon')).toEqual({ mode: 'eco', programmeOn: false });
    expect(onUpdate.mock.calls).toEqual([['did-salon'], ['did-chambre']]);
  });

  it('leaves a module alone right after a command', async () => {
    const { store, client, poller } = setup(() => Promise.resolve(ok(eco)));
    store.beginAction('did-salon');

    expect(await poller.pollOnce()).toEqual({ succeeded: 1, failed: 0 });
    expect(client.getReading.mock.calls).toEqual([['did-chambre']]);
  });

  it('does not count a busy module as a sign that the cloud answers', async () => {
    const { store, poller } = setup(() => Promise.resolve(err(outage)));
    store.beginAction('did-salon'); // a tap during the outage

    expect(await poller.pollOnce()).toEqual({ succeeded: 0, failed: 1 });
  });

  it('warns once when a module fails, then once when it is back', async () => {
    const { log, client, poller } = setup(() => Promise.resolve(err(outage)));

    await poller.pollOnce();
    await poller.pollOnce();
    expect(log.warn).toHaveBeenCalledTimes(2); // once per module
    expect(log.debug).toHaveBeenCalledTimes(2);

    client.getReading.mockResolvedValue(ok(eco));
    await poller.pollOnce();
    expect(log.info).toHaveBeenCalledWith('"Salon" answers again.');
  });

  it('warns once about an unknown mode', async () => {
    const { log, poller } = setup(() =>
      Promise.resolve(ok({ mode: null, rawMode: 'turbo', programmeOn: false })),
    );

    await poller.pollOnce();
    await poller.pollOnce();

    expect(log.warn).toHaveBeenCalledTimes(2);
    expect(log.warn).toHaveBeenCalledWith(expect.stringContaining('unknown mode (turbo)'));
  });
});

describe('Poller schedule', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('backs off while the cloud is down', async () => {
    const { client, poller } = setup(() => Promise.resolve(err(outage)));
    const rounds = () => client.getReading.mock.calls.length / 2;

    await poller.start();
    expect(rounds()).toBe(1);

    // Every module failed: the next round waits 2 minutes, and never more.
    await vi.advanceTimersByTimeAsync(2 * INTERVAL_MS - 1);
    expect(rounds()).toBe(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(rounds()).toBe(2);

    await vi.advanceTimersByTimeAsync(2 * INTERVAL_MS - 1);
    expect(rounds()).toBe(2);
    await vi.advanceTimersByTimeAsync(1);
    expect(rounds()).toBe(3);
    poller.stop();
  });

  it('keeps polling after an unexpected exception', async () => {
    const { log, client, poller } = setup(() => Promise.reject(new TypeError('boom')));

    await poller.start();
    expect(log.error).toHaveBeenCalledWith(expect.stringContaining('TypeError: boom'));

    client.getReading.mockResolvedValue(ok(eco));
    await vi.advanceTimersByTimeAsync(2 * INTERVAL_MS);
    expect(client.getReading).toHaveBeenCalledTimes(3);
    poller.stop();
  });

  it('does not plan another round when stopped during one', async () => {
    let open = (): void => undefined;
    const gate = new Promise<void>((resolve) => {
      open = resolve;
    });
    const { client, poller } = setup(async () => {
      await gate;
      return ok(eco);
    });

    const started = poller.start();
    poller.stop();
    open();
    await started;
    await vi.advanceTimersByTimeAsync(10 * INTERVAL_MS);

    expect(client.getReading).toHaveBeenCalledTimes(2);
  });

  it('stops for good', async () => {
    const { client, poller } = setup(() => Promise.resolve(ok(eco)));

    await poller.start();
    poller.stop();
    await vi.advanceTimersByTimeAsync(10 * INTERVAL_MS);

    expect(client.getReading).toHaveBeenCalledTimes(2);
  });
});
