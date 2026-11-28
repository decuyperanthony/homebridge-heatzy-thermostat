import * as hap from '@homebridge/hap-nodejs';
import { describe, expect, it, onTestFinished, vi } from 'vitest';
import { HeatzyPlatform } from '../src/platform.js';
import { accessoryUuidSeed } from '../src/plugin.js';
import { FAKE_PASSWORD, FAKE_USERNAME, FakeHeatzyCloud } from './fake-heatzy-cloud.js';
import { fakeHomebridge } from './fake-homebridge.js';
import { fakeLog } from './helpers.js';

describe('HeatzyPlatform', () => {
  it('stays idle until it is configured', async () => {
    const homebridge = await fakeHomebridge();
    const log = fakeLog();

    new HeatzyPlatform(log, { platform: 'HeatzyThermostat' }, homebridge.api);

    expect(log.warn).toHaveBeenCalledWith(expect.stringContaining('Not configured yet'));
    expect(homebridge.listenerCount()).toBe(1); // didFinishLaunching only, see below
  });

  it('makes cached accessories answer "No response" while the config is missing or invalid', async () => {
    const homebridge = await fakeHomebridge();
    const platform = new HeatzyPlatform(fakeLog(), { username: 'me@example.com' }, homebridge.api);
    const cached = new homebridge.api.platformAccessory(
      'Salon',
      hap.uuid.generate(accessoryUuidSeed('did-salon')),
    );
    const thermostat = cached.addService(hap.Service.Thermostat, 'Salon');

    platform.configureAccessory(cached);
    homebridge.emit('didFinishLaunching');

    const target = thermostat.getCharacteristic(hap.Characteristic.TargetHeatingCoolingState);
    await expect(target.handleGetRequest()).rejects.toBe(
      hap.HAPStatus.SERVICE_COMMUNICATION_FAILURE,
    );
    await expect(target.handleSetRequest(1)).rejects.toBe(
      hap.HAPStatus.SERVICE_COMMUNICATION_FAILURE,
    );
  });

  it('lists what is wrong with an invalid config, and stays off', async () => {
    const homebridge = await fakeHomebridge();
    const log = fakeLog();

    new HeatzyPlatform(log, { username: 'me@example.com', pollInterval: 1 }, homebridge.api);

    expect(log.error).toHaveBeenCalledWith(expect.stringContaining('password: is required'));
    expect(log.error).toHaveBeenCalledWith(expect.stringContaining('pollInterval'));
    expect(homebridge.listenerCount()).toBe(1);
  });

  it('starts when Homebridge has finished launching, and stops on shutdown', async () => {
    const cloud = await FakeHeatzyCloud.start();
    onTestFinished(() => cloud.close());
    const homebridge = await fakeHomebridge();
    const config = { username: FAKE_USERNAME, password: FAKE_PASSWORD, apiBaseUrl: cloud.url };

    new HeatzyPlatform(fakeLog(), config, homebridge.api);
    expect(homebridge.registered()).toEqual([]);

    homebridge.emit('didFinishLaunching');
    await vi.waitFor(() => {
      expect(homebridge.registered()).toHaveLength(2);
    });
    homebridge.emit('shutdown');
  });

  it('hands the accessories restored from the cache over to the plugin', async () => {
    const cloud = await FakeHeatzyCloud.start();
    onTestFinished(() => cloud.close());
    const homebridge = await fakeHomebridge();
    const config = { username: FAKE_USERNAME, password: FAKE_PASSWORD, apiBaseUrl: cloud.url };
    const platform = new HeatzyPlatform(fakeLog(), config, homebridge.api);
    const cached = new homebridge.api.platformAccessory(
      'Salon',
      hap.uuid.generate(accessoryUuidSeed('did-salon')),
    );

    platform.configureAccessory(cached);
    homebridge.emit('didFinishLaunching');
    await vi.waitFor(() => {
      expect(homebridge.registered().map((accessory) => accessory.displayName)).toEqual([
        'Chambre',
      ]);
    });
    expect(cached.getService(hap.Service.Thermostat)).toBeDefined();
    homebridge.emit('shutdown');
  });
});
