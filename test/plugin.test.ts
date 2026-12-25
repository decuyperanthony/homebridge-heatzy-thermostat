// The plugin end to end: real HAP-NodeJS characteristics, a fake Heatzy cloud over HTTP.
import * as hap from '@homebridge/hap-nodejs';
import { describe, expect, it, onTestFinished, vi } from 'vitest';
import { parseConfig } from '../src/config.js';
import { accessoryUuidSeed, HeatzyPlugin } from '../src/plugin.js';
import { FAKE_PASSWORD, FAKE_USERNAME, FakeHeatzyCloud } from './fake-heatzy-cloud.js';
import { fakeHomebridge, required } from './fake-homebridge.js';
import { HeatzyError } from '../src/heatzy/errors.js';
import type { HeatzyDevice } from '../src/heatzy/client.js';
import { err, ok, type Result } from '../src/result.js';
import type { ReadAttribute } from '../src/room-temperature.js';
import { fakeLog, salon, testConfig } from './helpers.js';

const { Characteristic, HAPStatus, Service } = hap;
const { OFF, HEAT, COOL, AUTO } = Characteristic.TargetHeatingCoolingState;

const setup = async ({
  config = {},
  restoredFromCache = [],
  cachedFrostSwitch = false,
  cachedContext = {},
  cloudDown = false,
  readAttribute,
}: {
  config?: Record<string, unknown>;
  /** dids of accessories Homebridge restores from its cache, as a previous run saved them. */
  restoredFromCache?: readonly string[];
  cachedFrostSwitch?: boolean;
  /** Extra context saved in the cached accessories, as a previous run left it. */
  cachedContext?: Record<string, unknown>;
  cloudDown?: boolean;
  /** Stands for the matter-server that holds the room sensors. */
  readAttribute?: ReadAttribute;
} = {}) => {
  const cloud = await FakeHeatzyCloud.start();
  cloud.down = cloudDown;
  const homebridge = await fakeHomebridge();
  const parsed = parseConfig({
    username: FAKE_USERNAME,
    password: FAKE_PASSWORD,
    apiBaseUrl: cloud.url,
    ...config,
  });
  const log = fakeLog();
  const plugin = new HeatzyPlugin({
    log,
    api: homebridge.api,
    config: required(parsed.ok ? parsed.value : null, 'valid config'),
    ...(readAttribute === undefined ? {} : { readAttribute }),
  });
  onTestFinished(async () => {
    plugin.stop();
    await cloud.close();
  });

  const restored = restoredFromCache.map((did) => {
    const cached = new homebridge.api.platformAccessory(
      did,
      hap.uuid.generate(accessoryUuidSeed(did)),
    );
    cached.context['device'] = { did, name: did, productName: 'Pilote_SoC' };
    Object.assign(cached.context, cachedContext);
    if (cachedFrostSwitch) {
      cached.addService(Service.Switch, `${did} Hors-gel`, 'frost');
    }
    return cached;
  });
  await plugin.start(restored);

  const accessory = (name: string) =>
    required(
      homebridge.registered().find((candidate) => candidate.displayName === name) ??
        restored.find((candidate) => candidate.displayName === name),
      `accessory ${name}`,
    );
  const thermostat = (name: string) =>
    required(accessory(name).getService(Service.Thermostat), `thermostat ${name}`);
  return { cloud, homebridge, plugin, log, accessory, thermostat };
};

describe('comfort temperature per module', () => {
  it('shows its own Confort temperature for a module that has one', async () => {
    const { thermostat } = await setup({
      config: { comfortTemperature: 19, comfortOverrides: [{ module: 'Salon', temperature: 21 }] },
    });
    const target = (name: string) =>
      thermostat(name).getCharacteristic(Characteristic.TargetTemperature).handleGetRequest();

    // The fake cloud has the Salon in Confort and the Chambre in Eco (3.5 degrees lower).
    expect(await target('Salon')).toBe(21);
    expect(await target('Chambre')).toBe(15.5);
  });
});

describe('room temperature', () => {
  const salonSensor = { roomSensors: [{ module: 'Salon', nodeId: 9 }] };

  it('shows the temperature of the room instead of the one of the mode', async () => {
    const { thermostat } = await setup({
      config: salonSensor,
      readAttribute: ({ nodeId, path }) =>
        Promise.resolve(nodeId === 9 && path === '1/1026/0' ? 2163 : undefined),
    });
    const current = thermostat('Salon').getCharacteristic(Characteristic.CurrentTemperature);

    await vi.waitFor(async () => {
      expect(await current.handleGetRequest()).toBe(21.6);
    });
    // The module without a sensor keeps showing the temperature of its mode.
    expect(
      await thermostat('Chambre')
        .getCharacteristic(Characteristic.CurrentTemperature)
        .handleGetRequest(),
    ).toBe(15.5);
  });

  it('keeps the target on the mode: only the current temperature follows the room', async () => {
    const { thermostat } = await setup({
      config: salonSensor,
      readAttribute: () => Promise.resolve(2163),
    });
    const salonThermostat = thermostat('Salon');

    await vi.waitFor(async () => {
      expect(
        await salonThermostat
          .getCharacteristic(Characteristic.CurrentTemperature)
          .handleGetRequest(),
      ).toBe(21.6);
    });
    expect(
      await salonThermostat.getCharacteristic(Characteristic.TargetTemperature).handleGetRequest(),
    ).not.toBe(21.6);
  });

  it('falls back on the temperature of the mode when the sensor does not answer', async () => {
    const { thermostat, log } = await setup({
      config: salonSensor,
      readAttribute: () => Promise.resolve(undefined),
    });

    await vi.waitFor(() => {
      expect(log.warn).toHaveBeenCalledWith(expect.stringContaining('No room temperature'));
    });
    expect(
      await thermostat('Salon')
        .getCharacteristic(Characteristic.CurrentTemperature)
        .handleGetRequest(),
    ).toBe(19);
  });
});

describe('discovery', () => {
  it('shows each module as a thermostat with its current mode', async () => {
    const { homebridge, thermostat } = await setup();

    expect(homebridge.registered().map((accessory) => accessory.displayName)).toEqual([
      'Chambre',
      'Salon',
    ]);
    const chambre = thermostat('Chambre');
    expect(
      await chambre.getCharacteristic(Characteristic.TargetHeatingCoolingState).handleGetRequest(),
    ).toBe(COOL);
    expect(
      await chambre.getCharacteristic(Characteristic.CurrentTemperature).handleGetRequest(),
    ).toBe(15.5);
    expect(
      await thermostat('Salon')
        .getCharacteristic(Characteristic.CurrentHeatingCoolingState)
        .handleGetRequest(),
    ).toBe(HEAT);
  });

  it('shows the nominal temperature of the mode, in Celsius', async () => {
    const { thermostat } = await setup();
    const chambre = thermostat('Chambre');
    const target = chambre.getCharacteristic(Characteristic.TargetTemperature);
    const units = chambre.getCharacteristic(Characteristic.TemperatureDisplayUnits);

    expect(await target.handleGetRequest()).toBe(15.5);
    expect(await units.handleGetRequest()).toBe(Characteristic.TemperatureDisplayUnits.CELSIUS);
    await units.handleSetRequest(Characteristic.TemperatureDisplayUnits.FAHRENHEIT);

    await chambre.getCharacteristic(Characteristic.TargetHeatingCoolingState).handleSetRequest(OFF);
    expect(await target.handleGetRequest()).toBe(10);
  });

  it('reuses cached accessories, so Apple Home keeps their rooms and scenes', async () => {
    const { homebridge, accessory } = await setup({ restoredFromCache: ['did-salon'] });

    expect(homebridge.registered().map((candidate) => candidate.displayName)).toEqual(['Chambre']);
    expect(accessory('did-salon').getService(Service.Thermostat)).toBeDefined();
  });

  it('hides excluded modules and unregisters modules removed from the account', async () => {
    const { cloud, homebridge, plugin } = await setup({ config: { exclude: ['salon'] } });
    expect(homebridge.registered().map((accessory) => accessory.displayName)).toEqual(['Chambre']);

    cloud.modules.delete('did-chambre');
    cloud.modules.set('did-bureau', {
      ...cloud.module('did-salon'),
      did: 'did-bureau',
      dev_alias: 'Bureau',
    });
    await plugin.discover();
    expect(homebridge.registered().map((accessory) => accessory.displayName)).toEqual([
      'Chambre',
      'Bureau',
    ]);

    await plugin.discover(); // Absent twice in a row: really gone.
    expect(homebridge.registered().map((accessory) => accessory.displayName)).toEqual(['Bureau']);
  });

  it('keeps every accessory when the account answers an empty list', async () => {
    const { cloud, homebridge, plugin, log } = await setup();
    cloud.modules.clear();

    await plugin.discover();
    await plugin.discover();
    await plugin.discover();

    expect(homebridge.registered()).toHaveLength(2);
    expect(log.warn).toHaveBeenCalledWith(expect.stringContaining('Kept for now'));
  });

  it('keeps a module that was absent from one list only', async () => {
    const { cloud, homebridge, plugin } = await setup();
    const chambre = cloud.module('did-chambre');

    for (let glitch = 0; glitch < 3; glitch += 1) {
      cloud.modules.delete('did-chambre');
      await plugin.discover();
      cloud.modules.set('did-chambre', chambre);
      await plugin.discover();
    }

    expect(homebridge.registered()).toHaveLength(2);
  });

  it('follows a module renamed in the Heatzy app', async () => {
    const { cloud, accessory, plugin, homebridge } = await setup();
    cloud.modules.set('did-salon', { ...cloud.module('did-salon'), dev_alias: 'Séjour' });

    await plugin.discover();

    expect(accessory('Salon').context['device']).toMatchObject({ name: 'Séjour' });
    expect(homebridge.saves()).toBe(1);
  });

  it('removes a cached frost switch once the option is turned off', async () => {
    const { accessory } = await setup({
      restoredFromCache: ['did-salon'],
      cachedFrostSwitch: true,
    });

    expect(accessory('did-salon').getServiceById(Service.Switch, 'frost')).toBeUndefined();
  });
});

describe('commands from Apple Home', () => {
  it('Chauffer sends Confort, Refroidir sends Eco, Auto starts the programme', async () => {
    const { cloud, thermostat } = await setup();
    const target = thermostat('Chambre').getCharacteristic(
      Characteristic.TargetHeatingCoolingState,
    );

    await target.handleSetRequest(HEAT);
    expect(cloud.module('did-chambre').mode).toBe('cft');

    await target.handleSetRequest(COOL);
    expect(cloud.module('did-chambre').mode).toBe('eco');

    await target.handleSetRequest(AUTO);
    expect(cloud.module('did-chambre').timer_switch).toBe(1);
    expect(await target.handleGetRequest()).toBe(AUTO);

    await target.handleSetRequest(OFF);
    expect(cloud.module('did-chambre')).toMatchObject({ mode: 'stop', timer_switch: 0 });
  });

  it('never mixes the mode with another attribute: real Pilote_Soc modules ignore such writes', async () => {
    const { cloud, thermostat } = await setup();
    const target = thermostat('Chambre').getCharacteristic(
      Characteristic.TargetHeatingCoolingState,
    );

    for (const value of [AUTO, HEAT, AUTO, COOL, AUTO, OFF]) {
      await target.handleSetRequest(value);
    }

    expect(cloud.controls.every((call) => Object.keys(call.attrs).length === 1)).toBe(true);
    expect(cloud.controls.slice(-2).map((call) => call.attrs)).toEqual([
      { timer_switch: 0 },
      { mode: 'stop' },
    ]);
  });

  it('lets the last of two quick taps win', async () => {
    const { cloud, thermostat } = await setup();
    const target = thermostat('Chambre').getCharacteristic(
      Characteristic.TargetHeatingCoolingState,
    );

    await Promise.all([target.handleSetRequest(AUTO), target.handleSetRequest(HEAT)]);

    expect(cloud.controls.map((call) => call.attrs)).toEqual([
      { timer_switch: 1 },
      { timer_switch: 0 },
      { mode: 'cft' },
    ]);
    expect(cloud.module('did-chambre')).toMatchObject({ mode: 'cft', timer_switch: 0 });
    expect(await target.handleGetRequest()).toBe(HEAT);
  });

  it('keeps accepting commands after one failed', async () => {
    const { cloud, thermostat } = await setup();
    const target = thermostat('Salon').getCharacteristic(Characteristic.TargetHeatingCoolingState);

    cloud.down = true;
    await expect(target.handleSetRequest(COOL)).rejects.toBe(
      HAPStatus.SERVICE_COMMUNICATION_FAILURE,
    );
    cloud.down = false;
    await target.handleSetRequest(COOL);

    expect(cloud.module('did-salon').mode).toBe('eco');
  });

  it('does not touch the programme when it is off', async () => {
    const { cloud, thermostat } = await setup();

    await thermostat('Salon')
      .getCharacteristic(Characteristic.TargetHeatingCoolingState)
      .handleSetRequest(COOL);

    expect(cloud.controls).toEqual([{ did: 'did-salon', attrs: { mode: 'eco' } }]);
  });

  it('offers an optional Hors-gel switch', async () => {
    const { cloud, accessory } = await setup({ config: { frostSwitch: true } });
    const frost = required(accessory('Salon').getServiceById(Service.Switch, 'frost'), 'switch');
    const on = frost.getCharacteristic(Characteristic.On);

    await on.handleSetRequest(true);
    expect(cloud.module('did-salon').mode).toBe('fro');
    expect(await on.handleGetRequest()).toBe(true);

    await on.handleSetRequest(false);
    expect(cloud.module('did-salon').mode).toBe('eco');
  });

  it('has no window switch unless asked', async () => {
    const { accessory } = await setup();
    expect(accessory('Salon').getServiceById(Service.Switch, 'window')).toBeUndefined();
  });

  it('offers a "Chauffage coupé (fenêtre)" switch per radiator that remembers the mode', async () => {
    const { cloud, accessory } = await setup({ config: { windowSwitch: true } });
    const salon = required(accessory('Salon').getServiceById(Service.Switch, 'window'), 'switch');
    const chambre = required(
      accessory('Chambre').getServiceById(Service.Switch, 'window'),
      'switch',
    );
    expect(salon.displayName).toBe('Salon Chauffage coupé (fenêtre)');
    expect(chambre.displayName).toBe('Chambre Chauffage coupé (fenêtre)');
    const on = salon.getCharacteristic(Characteristic.On);

    await on.handleSetRequest(true);
    expect(cloud.module('did-salon').mode).toBe('stop');
    expect(await on.handleGetRequest()).toBe(true);
    expect(cloud.module('did-chambre').mode).toBe('eco');

    await on.handleSetRequest(false);
    expect(cloud.module('did-salon').mode).toBe('cft');
    expect(await on.handleGetRequest()).toBe(false);
  });

  it('keeps the first memory when the window opens twice', async () => {
    const { cloud, accessory } = await setup({ config: { windowSwitch: true } });
    const on = required(
      accessory('Salon').getServiceById(Service.Switch, 'window'),
      'switch',
    ).getCharacteristic(Characteristic.On);

    await on.handleSetRequest(true);
    await on.handleSetRequest(true);
    await on.handleSetRequest(false);

    expect(cloud.module('did-salon').mode).toBe('cft');
  });

  it('does nothing when closed without a memory', async () => {
    const { cloud, accessory } = await setup({ config: { windowSwitch: true } });
    const on = required(
      accessory('Salon').getServiceById(Service.Switch, 'window'),
      'switch',
    ).getCharacteristic(Characteristic.On);

    await on.handleSetRequest(false);

    expect(cloud.controls).toEqual([]);
  });

  it('restarts the programme that was running', async () => {
    const { cloud, accessory, thermostat } = await setup({ config: { windowSwitch: true } });
    await thermostat('Salon')
      .getCharacteristic(Characteristic.TargetHeatingCoolingState)
      .handleSetRequest(AUTO);
    const on = required(
      accessory('Salon').getServiceById(Service.Switch, 'window'),
      'switch',
    ).getCharacteristic(Characteristic.On);

    await on.handleSetRequest(true);
    expect(cloud.module('did-salon')).toMatchObject({ mode: 'stop', timer_switch: 0 });

    await on.handleSetRequest(false);
    expect(cloud.module('did-salon')).toMatchObject({ mode: 'cft', timer_switch: 1 });
  });

  it('remembers across a restart of Homebridge', async () => {
    const { cloud, accessory } = await setup({
      config: { windowSwitch: true },
      restoredFromCache: ['did-salon'],
      cachedContext: { beforeWindow: { mode: 'comfort', programmeOn: false } },
    });
    const on = required(
      accessory('did-salon').getServiceById(Service.Switch, 'window'),
      'switch',
    ).getCharacteristic(Characteristic.On);

    expect(await on.handleGetRequest()).toBe(true);
    await on.handleSetRequest(false);

    expect(cloud.module('did-salon').mode).toBe('cft');
  });

  it('lets a mode chosen by hand win, and cuts again at the next opening', async () => {
    const { cloud, accessory, thermostat } = await setup({ config: { windowSwitch: true } });
    const on = required(
      accessory('Salon').getServiceById(Service.Switch, 'window'),
      'switch',
    ).getCharacteristic(Characteristic.On);
    await on.handleSetRequest(true);

    await thermostat('Salon')
      .getCharacteristic(Characteristic.TargetHeatingCoolingState)
      .handleSetRequest(COOL);
    expect(await on.handleGetRequest()).toBe(false);

    // Closing the window now leaves the chosen mode alone.
    await on.handleSetRequest(false);
    expect(cloud.module('did-salon').mode).toBe('eco');

    await on.handleSetRequest(true);
    expect(cloud.module('did-salon').mode).toBe('stop');
  });

  it('also forgets the window when the frost switch is used', async () => {
    const { cloud, accessory } = await setup({
      config: { windowSwitch: true, frostSwitch: true },
    });
    const switchOf = (subtype: string) =>
      required(
        accessory('Salon').getServiceById(Service.Switch, subtype),
        'switch',
      ).getCharacteristic(Characteristic.On);
    await switchOf('window').handleSetRequest(true);

    await switchOf('frost').handleSetRequest(true);

    expect(await switchOf('window').handleGetRequest()).toBe(false);
    expect(cloud.module('did-salon').mode).toBe('fro');
  });

  it('answers "No response" and forgets nothing when the cloud fails', async () => {
    const { cloud, accessory } = await setup({ config: { windowSwitch: true } });
    const on = required(
      accessory('Salon').getServiceById(Service.Switch, 'window'),
      'switch',
    ).getCharacteristic(Characteristic.On);
    cloud.down = true;

    await expect(on.handleSetRequest(true)).rejects.toBeDefined();
    expect(await on.handleGetRequest()).toBe(false);

    cloud.down = false;
    await on.handleSetRequest(true);
    expect(cloud.module('did-salon').mode).toBe('stop');
  });

  it('ignores a temperature change: the radiator dial sets Confort', async () => {
    const { cloud, thermostat } = await setup();

    await thermostat('Salon')
      .getCharacteristic(Characteristic.TargetTemperature)
      .handleSetRequest(25);

    expect(cloud.controls).toEqual([]);
  });
});

describe('when the Heatzy cloud fails', () => {
  it('a command answers "No response" instead of crashing Homebridge', async () => {
    const { cloud, log, thermostat } = await setup();
    cloud.down = true;

    await expect(
      thermostat('Salon')
        .getCharacteristic(Characteristic.TargetHeatingCoolingState)
        .handleSetRequest(COOL),
    ).rejects.toBe(HAPStatus.SERVICE_COMMUNICATION_FAILURE);
    expect(log.error).toHaveBeenCalledWith(expect.stringContaining('HTTP 503'));
  });

  it('shows "No response" for cached modules when the cloud is down at startup', async () => {
    const { log, homebridge, thermostat } = await setup({
      restoredFromCache: ['did-salon'],
      cloudDown: true,
    });

    expect(log.error).toHaveBeenCalledWith(expect.stringContaining('Retrying in 5 minutes'));
    expect(homebridge.registered()).toEqual([]);
    await expect(
      thermostat('did-salon')
        .getCharacteristic(Characteristic.TargetHeatingCoolingState)
        .handleGetRequest(),
    ).rejects.toBe(HAPStatus.SERVICE_COMMUNICATION_FAILURE);
  });
});

describe('discovery retries', () => {
  it('lists the modules again 5 minutes after a failure', async () => {
    vi.useFakeTimers();
    onTestFinished(() => {
      vi.useRealTimers();
    });
    const homebridge = await fakeHomebridge();
    const client = {
      listDevices: vi
        .fn()
        .mockResolvedValueOnce(err(new HeatzyError({ kind: 'network', message: 'offline' })))
        .mockResolvedValue(ok([salon])),
      getReading: vi
        .fn()
        .mockResolvedValue(ok({ mode: 'eco', rawMode: 'eco', programmeOn: false })),
      send: vi.fn(),
    };
    const plugin = new HeatzyPlugin({
      log: fakeLog(),
      api: homebridge.api,
      config: testConfig(),
      client,
    });
    onTestFinished(() => {
      plugin.stop();
    });

    await plugin.start([]);
    expect(homebridge.registered()).toEqual([]);

    await vi.advanceTimersByTimeAsync(5 * 60_000);
    expect(homebridge.registered().map((accessory) => accessory.displayName)).toEqual(['Salon']);
  });

  it('logs an unexpected exception during a retry instead of crashing Homebridge', async () => {
    vi.useFakeTimers();
    onTestFinished(() => {
      vi.useRealTimers();
    });
    const homebridge = await fakeHomebridge();
    const log = fakeLog();
    const client = {
      listDevices: vi
        .fn()
        .mockResolvedValueOnce(err(new HeatzyError({ kind: 'network', message: 'offline' })))
        .mockRejectedValue(new TypeError('boom')),
      getReading: vi.fn(),
      send: vi.fn(),
    };
    const plugin = new HeatzyPlugin({ log, api: homebridge.api, config: testConfig(), client });
    onTestFinished(() => {
      plugin.stop();
    });

    await plugin.start([]);
    await vi.advanceTimersByTimeAsync(5 * 60_000);

    expect(log.error).toHaveBeenCalledWith(expect.stringContaining('TypeError: boom'));
  });

  it('leaves no timer behind when Homebridge stops during startup', async () => {
    vi.useFakeTimers();
    onTestFinished(() => {
      vi.useRealTimers();
    });
    const homebridge = await fakeHomebridge();
    let answer = (): void => undefined;
    const client = {
      listDevices: vi.fn(
        () =>
          new Promise<Result<readonly HeatzyDevice[], HeatzyError>>((resolve) => {
            answer = () => {
              resolve(ok([salon]));
            };
          }),
      ),
      getReading: vi.fn(),
      send: vi.fn(),
    };
    const plugin = new HeatzyPlugin({
      log: fakeLog(),
      api: homebridge.api,
      config: testConfig(),
      client,
    });

    const started = plugin.start([]);
    plugin.stop();
    answer();
    await started;
    await vi.advanceTimersByTimeAsync(7 * 3_600_000);

    expect(client.listDevices).toHaveBeenCalledTimes(1);
    expect(client.getReading).not.toHaveBeenCalled();
  });
});
