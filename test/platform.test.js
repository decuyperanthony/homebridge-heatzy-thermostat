// Runs the platform inside a minimal Homebridge API built on the real
// HAP-NodeJS, against the fake Heatzy cloud.
import { onTestFinished, test } from 'vitest';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import * as hap from '@homebridge/hap-nodejs';
import { HeatzyPlatform } from '../src/platform.js';
import { startFakeHeatzy } from './fake-heatzy.js';

// PlatformAccessory is not exported by Homebridge 2: load it from its file.
const { PlatformAccessory } = await import(
  new URL('../node_modules/homebridge/dist/platformAccessory.js', import.meta.url)
);

const { Service, Characteristic } = hap;

function makeApi() {
  const api = new EventEmitter();
  api.hap = hap;
  api.platformAccessory = PlatformAccessory;
  api.registered = [];
  api.registerPlatformAccessories = (_plugin, _platform, accessories) =>
    api.registered.push(...accessories);
  api.unregisterPlatformAccessories = (_plugin, _platform, accessories) => {
    api.registered = api.registered.filter((a) => !accessories.includes(a));
  };
  return api;
}

const silentLog = Object.assign(() => {}, { info() {}, warn() {}, error() {}, debug() {} });

async function setup(extraConfig = {}) {
  const fake = await startFakeHeatzy();
  const api = makeApi();
  const platform = new HeatzyPlatform(
    silentLog,
    { username: 'test@example.com', password: 'secret', apiBaseUrl: fake.url, ...extraConfig },
    api,
  );
  onTestFinished(async () => {
    platform.stop();
    await fake.close();
  });
  await platform.start();
  const byName = (name) => api.registered.find((a) => a.displayName === name);
  const thermostat = (name) => byName(name).getService(Service.Thermostat);
  return { fake, api, platform, byName, thermostat };
}

test('discovers each module as a thermostat with its current mode', async () => {
  const { api, thermostat } = await setup();
  assert.deepEqual(api.registered.map((a) => a.displayName).sort(), ['Chambre', 'Salon']);

  const chambre = thermostat('Chambre');
  assert.equal(
    await chambre.getCharacteristic(Characteristic.TargetHeatingCoolingState).handleGetRequest(),
    2,
  ); // Eco = Cool
  assert.equal(
    await chambre.getCharacteristic(Characteristic.CurrentTemperature).handleGetRequest(),
    15.5,
  );
  assert.equal(
    await thermostat('Salon')
      .getCharacteristic(Characteristic.CurrentHeatingCoolingState)
      .handleGetRequest(),
    1,
  ); // Confort = Heat
});

test('Apple Home "Chauffer" sends Confort, "Refroidir" sends Eco, "Auto" starts the programme', async () => {
  const { fake, thermostat } = await setup();
  const target = thermostat('Chambre').getCharacteristic(Characteristic.TargetHeatingCoolingState);

  const device = fake.state.devices.get('did-chambre');

  await target.handleSetRequest(1);
  assert.deepEqual(fake.state.controls.at(-1), { did: 'did-chambre', attrs: { mode: 'cft' } });
  assert.equal(device.mode, 'cft');

  await target.handleSetRequest(2);
  assert.deepEqual(fake.state.controls.at(-1).attrs, { mode: 'eco' });
  assert.equal(device.mode, 'eco');

  await target.handleSetRequest(3);
  assert.deepEqual(fake.state.controls.at(-1).attrs, { timer_switch: 1 });
  assert.equal(device.timer_switch, 1);
  assert.equal(await target.handleGetRequest(), 3);

  // Programme running: it is stopped in its own write, then the mode is sent alone.
  const before = fake.state.controls.length;
  await target.handleSetRequest(0);
  assert.deepEqual(
    fake.state.controls.slice(before).map((c) => c.attrs),
    [{ timer_switch: 0 }, { mode: 'stop' }],
  );
  assert.equal(device.timer_switch, 0);
  assert.equal(device.mode, 'stop');
});

test('a mode change does not touch timer_switch when the programme is off', async () => {
  const { fake, thermostat } = await setup();
  await thermostat('Salon')
    .getCharacteristic(Characteristic.TargetHeatingCoolingState)
    .handleSetRequest(2);
  assert.deepEqual(
    fake.state.controls.map((c) => c.attrs),
    [{ mode: 'eco' }],
  );
  assert.equal(fake.state.devices.get('did-salon').mode, 'eco');
});

test('optional Hors-gel switch', async () => {
  const { fake, byName } = await setup({ frostSwitch: true });
  const frost = byName('Salon').getServiceById(Service.Switch, 'frost');
  assert.ok(frost, 'frost switch exists');
  await frost.getCharacteristic(Characteristic.On).handleSetRequest(true);
  assert.deepEqual(fake.state.controls.at(-1), { did: 'did-salon', attrs: { mode: 'fro' } });
  assert.equal(fake.state.devices.get('did-salon').mode, 'fro');
  assert.equal(await frost.getCharacteristic(Characteristic.On).handleGetRequest(), true);
});

test('changing the temperature in Apple Home sends nothing to the radiator', async () => {
  const { fake, thermostat } = await setup();
  await thermostat('Salon')
    .getCharacteristic(Characteristic.TargetTemperature)
    .handleSetRequest(25);
  assert.equal(fake.state.controls.length, 0);
});

test('cloud down: a command fails cleanly instead of crashing Homebridge', async () => {
  const { fake, thermostat } = await setup();
  fake.state.down = true;
  const target = thermostat('Salon').getCharacteristic(Characteristic.TargetHeatingCoolingState);
  await assert.rejects(
    target.handleSetRequest(2),
    (err) => err === hap.HAPStatus.SERVICE_COMMUNICATION_FAILURE,
  );
});

test('stale data shows "No response" instead of a wrong state', async () => {
  const { platform, thermostat } = await setup();
  platform.states.get('did-salon').lastOkAt = 0;
  await assert.rejects(
    thermostat('Salon')
      .getCharacteristic(Characteristic.TargetHeatingCoolingState)
      .handleGetRequest(),
    (err) => err === hap.HAPStatus.SERVICE_COMMUNICATION_FAILURE,
  );
});

test('excluded modules are hidden, and removed ones are unregistered', async () => {
  const { api, platform, fake } = await setup({ exclude: ['Salon'] });
  assert.deepEqual(
    api.registered.map((a) => a.displayName),
    ['Chambre'],
  );
  fake.state.devices.delete('did-chambre');
  await platform.discover();
  assert.deepEqual(api.registered, []);
});

test('missing credentials disable the plugin without throwing', () => {
  const api = makeApi();
  assert.doesNotThrow(() => new HeatzyPlatform(silentLog, {}, api));
});
