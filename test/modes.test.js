import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  HK,
  Mode,
  attrsForTargetState,
  currentStateForMode,
  modeFromApi,
  modeToApi,
  nominalTemperature,
  targetStateFor,
} from '../src/modes.js';

test('reads string and numeric modes from the API', () => {
  assert.equal(modeFromApi('cft'), Mode.COMFORT);
  assert.equal(modeFromApi('eco'), Mode.ECO);
  assert.equal(modeFromApi('fro'), Mode.FROST);
  assert.equal(modeFromApi('stop'), Mode.OFF);
  assert.equal(modeFromApi('cft1'), Mode.COMFORT_MINUS_1);
  assert.equal(modeFromApi(1), Mode.ECO);
  assert.equal(modeFromApi('weird'), null);
  assert.equal(modeFromApi(undefined), null);
});

test('writes the string values accepted by Pilote_Soc modules', () => {
  assert.equal(modeToApi(Mode.COMFORT), 'cft');
  assert.equal(modeToApi(Mode.ECO), 'eco'); // the real fil-pilote Eco, not Confort -1
  assert.equal(modeToApi(Mode.FROST), 'fro');
  assert.equal(modeToApi(Mode.OFF), 'stop');
  assert.throws(() => modeToApi('nope'));
});

test('maps modes to HomeKit states', () => {
  assert.equal(currentStateForMode(Mode.COMFORT), HK.HEAT);
  assert.equal(currentStateForMode(Mode.COMFORT_MINUS_2), HK.HEAT);
  assert.equal(currentStateForMode(Mode.ECO), HK.COOL);
  assert.equal(currentStateForMode(Mode.FROST), HK.OFF);
  assert.equal(currentStateForMode(Mode.OFF), HK.OFF);
  assert.equal(targetStateFor(Mode.ECO, true), HK.AUTO);
  assert.equal(targetStateFor(Mode.ECO, false), HK.COOL);
});

test('builds control payloads with the mode alone, and AUTO keeps the current mode', () => {
  assert.deepEqual(attrsForTargetState(HK.HEAT), { mode: 'cft' });
  assert.deepEqual(attrsForTargetState(HK.COOL), { mode: 'eco' });
  assert.deepEqual(attrsForTargetState(HK.OFF), { mode: 'stop' });
  assert.deepEqual(attrsForTargetState(HK.AUTO), { timer_switch: 1 });
});

test('nominal temperatures follow the fil-pilote orders (Eco = Confort - 3.5)', () => {
  assert.equal(nominalTemperature(Mode.COMFORT, 19), 19);
  assert.equal(nominalTemperature(Mode.ECO, 19), 15.5);
  assert.equal(nominalTemperature(Mode.FROST, 19), 7);
});
