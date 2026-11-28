import { inspect } from 'node:util';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { FAKE_PASSWORD, FAKE_USERNAME, FakeHeatzyCloud } from '../../test/fake-heatzy-cloud.js';
import { HeatzyClient } from './client.js';

let cloud: FakeHeatzyCloud;
let client: HeatzyClient;

const clientFor = (
  options: {
    password?: string;
    timeoutMs?: number;
    writeTimeoutMs?: number;
    now?: () => number;
  } = {},
): HeatzyClient =>
  new HeatzyClient({
    username: FAKE_USERNAME,
    baseUrl: cloud.url,
    ...options,
    password: options.password ?? FAKE_PASSWORD,
  });

beforeEach(async () => {
  cloud = await FakeHeatzyCloud.start();
  client = clientFor();
});

afterEach(async () => {
  await cloud.close();
});

describe('reading modules', () => {
  it('lists the modules of the account', async () => {
    expect(await client.listDevices()).toEqual({
      ok: true,
      value: [
        { did: 'did-chambre', name: 'Chambre', productName: 'Pilote_SoC' },
        { did: 'did-salon', name: 'Salon', productName: 'Pilote_SoC' },
      ],
    });
  });

  it('follows the pages of a large account', async () => {
    await cloud.close();
    const modules = Array.from({ length: 150 }, (_, index) => ({
      did: `did-${String(index)}`,
      dev_alias: `Radiateur ${String(index)}`,
      product_name: 'Pilote_SoC',
      mode: 'eco',
      timer_switch: 0,
    }));
    cloud = await FakeHeatzyCloud.start(modules);
    const result = await clientFor().listDevices();

    expect(result.ok && result.value.length).toBe(150);
  });

  it('names a module after its product when it has no alias', async () => {
    cloud.modules.set('did-x', { ...cloud.module('did-salon'), did: 'did-x', dev_alias: '' });
    const result = await client.listDevices();

    expect(result.ok && result.value.at(-1)?.name).toBe('Pilote_SoC');
  });

  it('reads the mode and the programme of a module', async () => {
    cloud.module('did-salon').timer_switch = 1;

    expect(await client.getReading('did-salon')).toEqual({
      ok: true,
      value: { mode: 'comfort', rawMode: 'cft', programmeOn: true },
    });
  });

  it('reports an unknown mode as null, keeping the raw value for the logs', async () => {
    cloud.module('did-salon').mode = 'turbo';
    const result = await client.getReading('did-salon');

    expect(result.ok && result.value).toMatchObject({ mode: null, rawMode: 'turbo' });
  });
});

describe('sending commands', () => {
  it('sends a mode alone, as a string', async () => {
    const result = await client.send({
      did: 'did-chambre',
      command: { kind: 'set-mode', mode: 'comfort' },
    });

    expect(result.ok).toBe(true);
    expect(cloud.controls).toEqual([{ did: 'did-chambre', attrs: { mode: 'cft' } }]);
    expect(cloud.module('did-chambre').mode).toBe('cft');
  });

  it('switches the Heatzy programme with timer_switch only', async () => {
    await client.send({ did: 'did-chambre', command: { kind: 'set-programme', on: true } });

    expect(cloud.controls).toEqual([{ did: 'did-chambre', attrs: { timer_switch: 1 } }]);
    expect(cloud.module('did-chambre').timer_switch).toBe(1);
  });
});

describe('session', () => {
  it('shares one login between parallel calls', async () => {
    await Promise.all([
      client.getReading('did-chambre'),
      client.getReading('did-salon'),
      client.listDevices(),
    ]);

    expect(cloud.logins).toBe(1);
  });

  it('logs in again once when the token is revoked', async () => {
    await client.listDevices();
    cloud.revokeTokens();
    const result = await client.listDevices();

    expect(result.ok).toBe(true);
    expect(cloud.logins).toBe(2);
  });

  it('renews the token before it expires', async () => {
    cloud.tokenTtlSeconds = 60; // shorter than the 5-minute margin
    await client.listDevices();
    await client.listDevices();

    expect(cloud.logins).toBe(2);
  });

  it('reports a wrong password as an auth error, without retrying', async () => {
    const result = await clientFor({ password: 'wrong' }).listDevices();

    expect(result.ok || result.error).toMatchObject({ kind: 'auth', status: 400, code: 9005 });
    expect(cloud.logins).toBe(0);
  });

  it('waits 15 minutes after a wrong password before trying again', async () => {
    let now = 1_000_000;
    const rejected = clientFor({ password: 'wrong', now: () => now });

    await rejected.listDevices();
    const second = await rejected.getReading('did-salon');
    expect(second.ok || second.error.kind).toBe('auth');
    expect(cloud.loginAttempts).toBe(1);

    now += 15 * 60_000;
    await rejected.listDevices();
    expect(cloud.loginAttempts).toBe(2);
  });

  it('keeps the credentials out of inspected objects', () => {
    expect(inspect(client, { depth: 5 })).not.toContain(FAKE_PASSWORD);
  });
});

describe('failures are results, never exceptions', () => {
  it('reports a cloud outage', async () => {
    cloud.down = true;
    const result = await client.listDevices();

    expect(result.ok || result.error).toMatchObject({ kind: 'http', status: 503 });
    expect(result.ok || result.error.message).toContain('maintenance');
  });

  it('reports an unreachable cloud', async () => {
    await cloud.close();
    const result = await client.listDevices();
    cloud = await FakeHeatzyCloud.start();

    expect(result.ok || result.error.kind).toBe('network');
  });

  it('gives up after the timeout', async () => {
    cloud.delayMs = 200;
    const result = await clientFor({ timeoutMs: 50 }).listDevices();

    expect(result.ok || result.error).toMatchObject({ kind: 'network' });
    expect(result.ok || result.error.message).toContain('TimeoutError');
  });

  it.each([
    ['an empty body', ''],
    ['an HTML page', '<html>Bad gateway</html>'],
  ])('reports an HTTP error with %s', async (_label, body) => {
    const stub = new HeatzyClient({
      username: FAKE_USERNAME,
      password: FAKE_PASSWORD,
      fetch: (input) =>
        Promise.resolve(
          (input instanceof Request ? input.url : input.toString()).endsWith('/app/login')
            ? Response.json({ token: 't' })
            : new Response(body, { status: 502 }),
        ),
    });
    const result = await stub.listDevices();

    expect(result.ok || result.error).toMatchObject({ kind: 'http', status: 502, code: null });
  });

  it("gives a write less time than a read, so a plan fits in HomeKit's 10 s", async () => {
    cloud.delayMs = 200;
    const slow = clientFor({ timeoutMs: 2_000, writeTimeoutMs: 50 });

    expect((await slow.listDevices()).ok).toBe(true);
    const write = await slow.send({ did: 'did-salon', command: { kind: 'set-mode', mode: 'eco' } });
    expect(write.ok || write.error.message).toContain('TimeoutError');
  });

  it('stops when the cloud never stops sending modules', async () => {
    const page = {
      devices: Array.from({ length: 100 }, (_, index) => ({ did: `did-${String(index)}` })),
    };
    const fetch = vi.fn((input: string | URL | Request) =>
      Promise.resolve(
        (input instanceof Request ? input.url : input.toString()).endsWith('/app/login')
          ? Response.json({ token: 't' })
          : Response.json(page),
      ),
    );
    const endless = new HeatzyClient({ username: FAKE_USERNAME, password: FAKE_PASSWORD, fetch });
    const result = await endless.listDevices();

    expect(result.ok || result.error.kind).toBe('invalid-response');
    expect(fetch).toHaveBeenCalledTimes(51); // one login, 50 pages
  });

  it('rejects a body that does not match the API', async () => {
    const stub = new HeatzyClient({
      username: FAKE_USERNAME,
      password: FAKE_PASSWORD,
      fetch: (input) =>
        Promise.resolve(
          (input instanceof Request ? input.url : input.toString()).endsWith('/app/login')
            ? Response.json({ token: 't' })
            : Response.json({ devices: 'not a list' }),
        ),
    });
    const result = await stub.listDevices();

    expect(result.ok || result.error.kind).toBe('invalid-response');
  });
});
