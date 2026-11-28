// Starts the real Homebridge binary with the built plugin (dist/) against the fake Heatzy cloud.
// Run with `pnpm smoke`, which builds first.
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { readFileSync } from 'node:fs';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { z } from 'zod';
import { FAKE_PASSWORD, FAKE_USERNAME, FakeHeatzyCloud } from '../fake-heatzy-cloud.js';

const root = fileURLToPath(new URL('../..', import.meta.url));
const homebridgeDir = path.join(root, 'node_modules/homebridge');

/** The binary moved between Homebridge 1 (bin/homebridge) and 2 (bin/homebridge.js). */
const homebridgeBin = (): string => {
  const manifest: unknown = JSON.parse(
    readFileSync(path.join(homebridgeDir, 'package.json'), 'utf8'),
  );
  const { bin } = z
    .object({ bin: z.union([z.string(), z.object({ homebridge: z.string() })]) })
    .parse(manifest);
  return path.join(homebridgeDir, typeof bin === 'string' ? bin : bin.homebridge);
};

let cloud: FakeHeatzyCloud;

beforeAll(async () => {
  cloud = await FakeHeatzyCloud.start();
});

afterAll(async () => {
  await cloud.close();
});

/** Runs Homebridge until `ready` matches its output (or 30 s pass), then stops it. */
const runHomebridge = async (platform: Record<string, unknown>, ready: RegExp): Promise<string> => {
  const storage = await mkdtemp(path.join(tmpdir(), 'heatzy-smoke-'));
  try {
    await writeFile(
      path.join(storage, 'config.json'),
      JSON.stringify({
        bridge: {
          name: 'Heatzy smoke',
          username: '0E:11:22:33:44:55',
          port: 51899,
          pin: '031-45-154',
        },
        platforms: [{ platform: 'HeatzyThermostat', ...platform }],
      }),
    );
    const child = spawn(
      process.execPath,
      [homebridgeBin(), '-U', storage, '-P', root, '--strict-plugin-resolution', '-Q', '-T'],
      { stdio: ['ignore', 'pipe', 'pipe'] },
    );
    const exited = once(child, 'exit'); // listened to now, in case Homebridge exits early
    let output = '';
    child.stdout.on('data', (chunk: Buffer) => (output += chunk.toString()));
    child.stderr.on('data', (chunk: Buffer) => (output += chunk.toString()));

    const deadline = Date.now() + 30_000;
    while (Date.now() < deadline && child.exitCode === null && !ready.test(output)) {
      await new Promise((resolve) => setTimeout(resolve, 200));
    }
    await new Promise((resolve) => setTimeout(resolve, 1000)); // let a crash surface, if any
    child.kill('SIGTERM');
    await exited;
    return output;
  } finally {
    await rm(storage, { recursive: true, force: true });
  }
};

describe('with the real Homebridge', () => {
  it('loads the plugin and discovers the modules', async () => {
    const output = await runHomebridge(
      {
        username: FAKE_USERNAME,
        password: FAKE_PASSWORD,
        apiBaseUrl: cloud.url,
        frostSwitch: true,
      },
      /Heatzy modules: Chambre, Salon/,
    );

    expect(output).toMatch(/Loaded plugin: homebridge-heatzy-thermostat/);
    expect(output).toMatch(/Heatzy modules: Chambre, Salon/);
    expect(output).not.toMatch(/TypeError|Unhandled|uncaught/i);
    expect(output).not.toContain(FAKE_PASSWORD);
  });

  it('stays idle without a config', async () => {
    const loginsBefore = cloud.logins;
    const output = await runHomebridge({}, /Not configured yet/);

    expect(output).toMatch(/Not configured yet/);
    expect(output).not.toMatch(/TypeError|Unhandled|uncaught/i);
    expect(cloud.logins).toBe(loginsBefore);
  });
});
