import { describe, expect, it } from 'vitest';
import { parseConfig } from './config.js';

const credentials = { username: 'me@example.com', password: 'hunter2' };

describe('parseConfig', () => {
  it('applies the defaults', () => {
    const result = parseConfig({ platform: 'HeatzyThermostat', ...credentials });

    expect(result).toEqual({
      ok: true,
      value: {
        username: 'me@example.com',
        password: 'hunter2',
        pollIntervalMs: 60_000,
        comfortTemperature: 19,
        frostSwitch: false,
        windowSwitch: false,
        excluded: new Set(),
        comfortOverrides: [],
        roomSensors: [],
        windowSensors: [],
        matterServerUrl: 'ws://127.0.0.1:5580/ws',
        apiBaseUrl: undefined,
      },
    });
  });

  it('lower-cases the excluded names and ignores blank rows', () => {
    const result = parseConfig({ ...credentials, exclude: ['Salon', ' Bureau ', '  '] });

    expect(result.ok && [...result.value.excluded]).toEqual(['salon', 'bureau']);
  });

  it.each([undefined, null, 'oops', {}, { platform: 'HeatzyThermostat', name: 'Heatzy' }])(
    'treats %j as not configured, so the plugin stays idle',
    (raw) => {
      expect(parseConfig(raw)).toEqual({ ok: false, error: { kind: 'not-configured' } });
    },
  );

  it('lists every invalid field', () => {
    const result = parseConfig({
      username: ' ',
      password: 'x',
      pollInterval: 5,
      frostSwitch: 'yes',
    });

    expect(result).toEqual({
      ok: false,
      error: {
        kind: 'invalid',
        issues: [
          'username: is required',
          expect.stringMatching(/^pollInterval: /),
          expect.stringMatching(/^frostSwitch: /),
        ],
      },
    });
  });

  it.each(['http://127.0.0.1:8080', 'https://eu.example.com'])('accepts the API URL %s', (url) => {
    expect(parseConfig({ ...credentials, apiBaseUrl: url }).ok).toBe(true);
  });

  it('refuses to send the credentials in clear text over the network', () => {
    expect(parseConfig({ ...credentials, apiBaseUrl: 'http://example.com' })).toEqual({
      ok: false,
      error: { kind: 'invalid', issues: ['apiBaseUrl: must use https, or http on localhost only'] },
    });
  });

  it('never repeats the password in an error', () => {
    const result = parseConfig({ username: 'me@example.com', password: 12345678 });

    expect(JSON.stringify(result)).not.toContain('12345678');
  });

  it('reads a room sensor per module, with endpoint 1 by default', () => {
    const result = parseConfig({
      ...credentials,
      roomSensors: [
        { module: ' Salon ', nodeId: 9 },
        { module: 'Chambre', nodeId: 8, endpoint: 2 },
      ],
    });

    expect(result.ok && result.value.roomSensors).toEqual([
      { module: 'salon', nodeId: 9, endpoint: 1 },
      { module: 'chambre', nodeId: 8, endpoint: 2 },
    ]);
  });

  it('refuses a room sensor without a node', () => {
    const result = parseConfig({ ...credentials, roomSensors: [{ module: 'Salon' }] });

    expect(result.ok).toBe(false);
  });

  it('only talks to a matter-server on this machine', () => {
    expect(parseConfig({ ...credentials, matterServerUrl: 'ws://localhost:5580/ws' }).ok).toBe(
      true,
    );
    expect(parseConfig({ ...credentials, matterServerUrl: 'ws://192.168.1.50:5580/ws' })).toEqual({
      ok: false,
      error: { kind: 'invalid', issues: ['matterServerUrl: must be ws:// on localhost'] },
    });
  });

  it('reads a Confort temperature per module, lower-cased', () => {
    const result = parseConfig({
      ...credentials,
      comfortOverrides: [{ module: ' Chambre ', temperature: 20 }],
    });

    expect(result.ok && result.value.comfortOverrides).toEqual([
      { module: 'chambre', temperature: 20 },
    ]);
  });

  it('refuses a Confort temperature out of range', () => {
    expect(
      parseConfig({ ...credentials, comfortOverrides: [{ module: 'Salon', temperature: 40 }] }).ok,
    ).toBe(false);
  });
});
