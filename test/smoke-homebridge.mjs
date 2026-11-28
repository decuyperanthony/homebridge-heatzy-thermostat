// Starts the real Homebridge binary with this plugin against the fake Heatzy
// cloud, and checks the logs. Run with: npm run smoke
import { spawn } from 'node:child_process';
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { startFakeHeatzy } from './fake-heatzy.js';

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const fake = await startFakeHeatzy();
const storage = mkdtempSync(path.join(tmpdir(), 'hb-heatzy-'));
writeFileSync(
  path.join(storage, 'config.json'),
  JSON.stringify({
    bridge: { name: 'Heatzy test', username: '0E:11:22:33:44:55', port: 51899, pin: '031-45-154' },
    platforms: [
      {
        platform: 'HeatzyThermostat',
        username: 'test@example.com',
        password: 'secret',
        apiBaseUrl: fake.url,
        frostSwitch: true,
      },
    ],
  }),
);

const hb = spawn(
  process.execPath,
  [
    path.join(root, 'node_modules/homebridge/bin/homebridge.js'),
    '-U',
    storage,
    '-P',
    root,
    '--strict-plugin-resolution',
    '-Q',
    '-T',
  ],
  { stdio: ['ignore', 'pipe', 'pipe'] },
);
let output = '';
hb.stdout.on('data', (d) => (output += d));
hb.stderr.on('data', (d) => (output += d));

const deadline = Date.now() + 30_000;
while (Date.now() < deadline && !/Heatzy modules: Chambre, Salon/.test(output)) {
  await new Promise((r) => setTimeout(r, 250));
}
await new Promise((r) => setTimeout(r, 1500));
hb.kill('SIGTERM');
await new Promise((r) => hb.on('exit', r));
await fake.close();
rmSync(storage, { recursive: true, force: true });

console.log(output);
const checks = {
  'plugin loaded': /homebridge-heatzy-thermostat/.test(output),
  'modules discovered': /Heatzy modules: Chambre, Salon/.test(output),
  'no crash': !/(TypeError|Unhandled|uncaught)/i.test(output),
  'password never logged': !output.includes('secret'),
};
console.table(checks);
process.exit(Object.values(checks).every(Boolean) ? 0 : 1);
