import { vi } from 'vitest';
import { parseConfig, type PluginConfig } from '../src/config.js';
import type { HeatzyDevice } from '../src/heatzy/client.js';

type LogMethod = (message: string) => void;

export const fakeLog = () => ({
  debug: vi.fn<LogMethod>(),
  info: vi.fn<LogMethod>(),
  warn: vi.fn<LogMethod>(),
  error: vi.fn<LogMethod>(),
});

export const salon: HeatzyDevice = { did: 'did-salon', name: 'Salon', productName: 'Pilote_SoC' };
export const chambre: HeatzyDevice = {
  did: 'did-chambre',
  name: 'Chambre',
  productName: 'Pilote_SoC',
};

/** A clock the test moves by hand. */
export const manualClock = (
  start = 1_000_000,
): { now: () => number; advance: (ms: number) => void } => {
  let time = start;
  return {
    now: () => time,
    advance: (ms) => {
      time += ms;
    },
  };
};

/** A valid plugin config for tests. */
export const testConfig = (overrides: Record<string, unknown> = {}): PluginConfig => {
  const parsed = parseConfig({ username: 'test@example.com', password: 'secret', ...overrides });
  if (!parsed.ok) {
    throw new Error(`Invalid test config: ${JSON.stringify(parsed.error)}`);
  }
  return parsed.value;
};
