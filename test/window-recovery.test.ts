// What can go wrong around the window switch: the radiator must never stay off once the window is shut.
import * as hap from '@homebridge/hap-nodejs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Command } from '../src/domain/homekit.js';
import type { DeviceReading } from '../src/heatzy/client.js';
import { HeatzyError } from '../src/heatzy/errors.js';
import { accessoryUuidSeed, HeatzyPlugin } from '../src/plugin.js';
import { err, ok } from '../src/result.js';
import { fakeHomebridge, required } from './fake-homebridge.js';
import { fakeLog, salon, testConfig } from './helpers.js';

const { Characteristic, Service } = hap;
const MINUTE_MS = 60_000;
const offline = err(new HeatzyError({ kind: 'network', message: 'offline' }));

/** A radiator behind a cloud that can fail, lag, or accept an order without following it. */
class FakeRadiator {
  mode: DeviceReading['mode'] = 'comfort';
  programmeOn = false;
  down = false;
  /** While set, readings repeat this older state, as the real cloud does. */
  repeats: Pick<DeviceReading, 'mode' | 'programmeOn'> | null = null;
  /** Accepts commands and does nothing. */
  deaf = false;
  refusesModes = false;
  readonly sent: Command[] = [];

  readonly client = {
    listDevices: () => Promise.resolve(this.down ? offline : ok([salon])),
    getReading: () => {
      const { mode, programmeOn } = this.repeats ?? this;
      return Promise.resolve(this.down ? offline : ok({ mode, rawMode: mode, programmeOn }));
    },
    send: ({ command }: { command: Command }) => {
      if (this.down || (this.refusesModes && command.kind === 'set-mode')) {
        return Promise.resolve(offline);
      }
      this.sent.push(command);
      if (!this.deaf) {
        if (command.kind === 'set-mode') {
          this.mode = command.mode;
        } else {
          this.programmeOn = command.on;
        }
      }
      return Promise.resolve(ok(undefined));
    },
  };
}

const setup = async ({
  radiator = new FakeRadiator(),
  context,
  contact,
}: {
  radiator?: FakeRadiator;
  /** What a previous run left in the accessory cache. */
  context?: Record<string, unknown>;
  /** The window's contact sensor: true while shut. */
  contact?: () => unknown;
} = {}) => {
  const homebridge = await fakeHomebridge();
  const log = fakeLog();
  const plugin = new HeatzyPlugin({
    log,
    api: homebridge.api,
    config: testConfig({
      windowSwitch: true,
      ...(contact ? { windowSensors: [{ module: 'salon', nodeId: 16 }] } : {}),
    }),
    client: radiator.client,
    ...(contact
      ? {
          readAttribute: ({ nodeId, path }) =>
            Promise.resolve(nodeId === 16 && path === '1/69/0' ? contact() : undefined),
        }
      : {}),
  });
  const cached = new homebridge.api.platformAccessory(
    'Salon',
    hap.uuid.generate(accessoryUuidSeed(salon.did)),
  );
  Object.assign(cached.context, { device: salon, ...context });
  await plugin.start([cached]);
  cleanups.push(() => {
    plugin.stop();
  });
  const on = required(cached.getServiceById(Service.Switch, 'window'), 'switch').getCharacteristic(
    Characteristic.On,
  );
  return {
    radiator,
    plugin,
    log,
    homebridge,
    context: cached.context,
    openWindow: () => on.handleSetRequest(true),
    shutWindow: () => on.handleSetRequest(false),
    isCut: () => on.handleGetRequest(),
    choose: (target: number) =>
      required(cached.getService(Service.Thermostat), 'thermostat')
        .getCharacteristic(Characteristic.TargetHeatingCoolingState)
        .handleSetRequest(target),
  };
};

let cleanups: (() => void)[] = [];
beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  for (const cleanup of cleanups) {
    cleanup();
  }
  cleanups = [];
  vi.useRealTimers();
});
const minutes = (count: number) => vi.advanceTimersByTimeAsync(count * MINUTE_MS);

describe('the cloud is down when the window is shut', () => {
  it('puts the heating back once the cloud answers again', async () => {
    const { radiator, openWindow, shutWindow, isCut } = await setup();
    await openWindow();
    await minutes(1);
    radiator.down = true;
    await expect(shutWindow()).rejects.toBeDefined();
    expect(await isCut()).toBe(true); // Honest: the radiator is still off.
    await minutes(10);

    radiator.down = false;
    await minutes(2);

    expect(radiator.mode).toBe('comfort');
    expect(await isCut()).toBe(false);
  });

  it('does it after a restart of Homebridge too', async () => {
    const radiator = new FakeRadiator();
    radiator.mode = 'off';
    await setup({
      radiator,
      context: { beforeWindow: { mode: 'eco', programmeOn: false }, windowShutWanted: true },
    });
    await minutes(1);

    expect(radiator.mode).toBe('eco');
  });

  it('gives up when someone picks a mode meanwhile', async () => {
    const { radiator, openWindow, shutWindow, choose } = await setup();
    await openWindow();
    radiator.down = true;
    await expect(shutWindow()).rejects.toBeDefined();
    radiator.down = false;
    await choose(Characteristic.TargetHeatingCoolingState.COOL);

    await minutes(10);

    expect(radiator.mode).toBe('eco');
  });

  it('stays cut when the window opens again before the retry', async () => {
    const { radiator, openWindow, shutWindow } = await setup();
    await openWindow();
    radiator.down = true;
    await expect(shutWindow()).rejects.toBeDefined();
    radiator.down = false;
    await openWindow();
    await minutes(10);
    expect(radiator.mode).toBe('off');

    await shutWindow();
    expect(radiator.mode).toBe('comfort');
  });
});

describe('the cloud is down when the window opens', () => {
  it('cuts the heating once the cloud answers, and puts it back', async () => {
    const { radiator, openWindow, shutWindow } = await setup();
    radiator.down = true;
    await expect(openWindow()).rejects.toBeDefined();
    radiator.down = false;
    await minutes(2);
    expect(radiator.mode).toBe('off');

    await shutWindow();
    expect(radiator.mode).toBe('comfort');
  });

  it('does nothing when the window was shut meanwhile', async () => {
    const { radiator, openWindow, shutWindow } = await setup();
    radiator.down = true;
    await expect(openWindow()).rejects.toBeDefined();
    radiator.down = false;
    await shutWindow();
    await minutes(10);

    expect(radiator.sent).toEqual([]);
  });

  it('remembers the programme when only the mode was refused', async () => {
    const { radiator, openWindow, shutWindow } = await setup();
    radiator.programmeOn = true;
    await minutes(1);
    radiator.refusesModes = true;
    await expect(openWindow()).rejects.toBeDefined();
    radiator.refusesModes = false;
    await minutes(2);
    expect(radiator).toMatchObject({ mode: 'off', programmeOn: false });

    await shutWindow();
    expect(radiator).toMatchObject({ mode: 'comfort', programmeOn: true });
  });
});

describe('the state is not known yet', () => {
  it('waits for the first reading instead of remembering nothing', async () => {
    const radiator = new FakeRadiator();
    radiator.down = true;
    const { openWindow, shutWindow } = await setup({ radiator });
    await expect(openWindow()).rejects.toBeDefined();
    radiator.down = false;
    await minutes(3);
    expect(radiator.mode).toBe('off');

    await shutWindow();
    expect(radiator).toMatchObject({ mode: 'comfort', programmeOn: false });
  });
});

describe('the cloud repeats an old state', () => {
  it('remembers the mode that was asked for, not the old "off" the cloud still shows', async () => {
    const { radiator, openWindow, shutWindow } = await setup();
    await openWindow();
    await shutWindow();
    radiator.repeats = { mode: 'off', programmeOn: false };
    await minutes(30); // As seen on 25/12/2026: "off" for half an hour after the window was shut.

    await openWindow();
    await shutWindow();

    expect(radiator.mode).toBe('comfort');
  });

  it('shows the mode that was asked for while the cloud catches up', async () => {
    const { radiator, choose, log } = await setup();
    await choose(Characteristic.TargetHeatingCoolingState.COOL);
    radiator.repeats = { mode: 'comfort', programmeOn: false };
    await minutes(3);
    radiator.repeats = null;
    await minutes(5);

    const changes = log.info.mock.calls.map(([line]) => line).filter((line) => line.includes('->'));
    expect(changes).toEqual(['Mode of "Salon": comfort -> eco']);
  });

  it('still notices a change made on the radiator', async () => {
    const { radiator, choose, openWindow, shutWindow } = await setup();
    await choose(Characteristic.TargetHeatingCoolingState.COOL);
    await minutes(1);
    radiator.mode = 'frost';
    await minutes(1);

    await openWindow();
    await shutWindow();
    expect(radiator.mode).toBe('frost');
  });

  it('sends the mode once more when the radiator did not follow', async () => {
    const { radiator, openWindow, shutWindow } = await setup();
    await openWindow();
    await minutes(6);
    radiator.deaf = true;
    await shutWindow();
    expect(radiator.mode).toBe('off');
    radiator.deaf = false;
    await minutes(7);

    expect(radiator.mode).toBe('comfort');
    const sent = radiator.sent.length;
    await minutes(60);
    expect(radiator.sent).toHaveLength(sent);
  });
});

describe('the switch stayed on', () => {
  it('cuts again when the radiator was started from the Heatzy app', async () => {
    const { radiator, openWindow, shutWindow } = await setup();
    await openWindow();
    await minutes(6);
    radiator.mode = 'eco';
    await minutes(6);

    await openWindow();
    expect(radiator.mode).toBe('off');
    await shutWindow();
    expect(radiator.mode).toBe('eco');
  });
});

describe('the window sensor', () => {
  it('puts the heating back when Homebridge missed the shutting', async () => {
    const radiator = new FakeRadiator();
    radiator.mode = 'off';
    await setup({
      radiator,
      context: { beforeWindow: { mode: 'comfort', programmeOn: false } },
      contact: () => true,
    });
    await minutes(2);

    expect(radiator.mode).toBe('comfort');
  });

  it.each([
    ['open', false],
    ['silent', undefined],
  ])('leaves the heating cut while the sensor is %s', async (_state, value) => {
    const { radiator, openWindow } = await setup({ contact: () => value });
    await openWindow();
    await minutes(30);

    expect(radiator.mode).toBe('off');
  });

  it('never touches a radiator that is off for another reason', async () => {
    const { radiator, choose } = await setup({ contact: () => true });
    await choose(Characteristic.TargetHeatingCoolingState.OFF);
    await minutes(30);

    expect(radiator.sent).toHaveLength(1);
  });
});

describe('a power cut', () => {
  it('finds the memory on disk: it is written when the window opens and when it is shut', async () => {
    const { homebridge, context, openWindow, shutWindow } = await setup();
    await openWindow();
    expect(homebridge.saves()).toBe(1);
    expect(context['beforeWindow']).toEqual({ mode: 'comfort', programmeOn: false });

    await shutWindow();
    expect(homebridge.saves()).toBe(2);
    expect(context['beforeWindow']).toBeUndefined();
  });
});
