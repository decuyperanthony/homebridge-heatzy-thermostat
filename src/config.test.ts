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
});
