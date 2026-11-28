import { onTestFinished, test } from 'vitest';
import assert from 'node:assert/strict';
import { HeatzyClient, HeatzyError } from '../src/heatzy-api.js';
import { startFakeHeatzy } from './fake-heatzy.js';

const creds = { username: 'test@example.com', password: 'secret' };

test('lists devices, reads state and sends control', async () => {
  const fake = await startFakeHeatzy();
  onTestFinished(() => fake.close());
  const client = new HeatzyClient({ ...creds, baseUrl: fake.url });

  const devices = await client.listDevices();
  assert.deepEqual(
    devices.map((d) => d.name),
    ['Chambre', 'Salon'],
  );

  // One read only: two reads could straddle a second and get different updatedAt values.
  const { updatedAt, ...state } = await client.getState('did-chambre');
  assert.deepEqual(state, { rawMode: 'eco', programmeOn: false });
  assert.equal(typeof updatedAt, 'number');

  await client.control('did-chambre', { mode: 'cft' });
  assert.equal((await client.getState('did-chambre')).rawMode, 'cft');
  assert.equal(fake.state.logins, 1, 'token is reused between calls');
});

test('logs in again once when the token is rejected', async () => {
  const fake = await startFakeHeatzy();
  onTestFinished(() => fake.close());
  const client = new HeatzyClient({ ...creds, baseUrl: fake.url });

  await client.listDevices();
  fake.revokeTokens();
  await client.listDevices();
  assert.equal(fake.state.logins, 2);
});

test('refreshes the token before it expires', async () => {
  const fake = await startFakeHeatzy({ tokenTtlSeconds: 60 }); // less than the 5 min margin
  onTestFinished(() => fake.close());
  const client = new HeatzyClient({ ...creds, baseUrl: fake.url });
  await client.listDevices();
  await client.listDevices();
  assert.equal(fake.state.logins, 2);
});

test('shares one login between parallel calls', async () => {
  const fake = await startFakeHeatzy();
  onTestFinished(() => fake.close());
  const client = new HeatzyClient({ ...creds, baseUrl: fake.url });
  await Promise.all([
    client.getState('did-chambre'),
    client.getState('did-salon'),
    client.listDevices(),
  ]);
  assert.equal(fake.state.logins, 1);
});

test('wrong password gives a clear HeatzyError', async () => {
  const fake = await startFakeHeatzy();
  onTestFinished(() => fake.close());
  const client = new HeatzyClient({
    username: 'test@example.com',
    password: 'bad',
    baseUrl: fake.url,
  });
  await assert.rejects(
    client.listDevices(),
    (err) => err instanceof HeatzyError && err.code === 9005,
  );
});

test('network failure is reported, not thrown as TypeError (bug of the old plugin)', async () => {
  const client = new HeatzyClient({ ...creds, baseUrl: 'http://127.0.0.1:1' });
  await assert.rejects(
    client.listDevices(),
    (err) => err instanceof HeatzyError && /unreachable/.test(err.message),
  );
});

test('server errors are reported with their HTTP status', async () => {
  const fake = await startFakeHeatzy();
  onTestFinished(() => fake.close());
  const client = new HeatzyClient({ ...creds, baseUrl: fake.url });
  await client.listDevices();
  fake.state.down = true;
  await assert.rejects(
    client.getState('did-salon'),
    (err) => err instanceof HeatzyError && err.status === 503,
  );
});

test('never puts the password in error messages', async () => {
  const fake = await startFakeHeatzy();
  onTestFinished(() => fake.close());
  const client = new HeatzyClient({
    username: 'test@example.com',
    password: 'bad-secret-123',
    baseUrl: fake.url,
  });
  await assert.rejects(client.listDevices(), (err) => !err.message.includes('bad-secret-123'));
});
