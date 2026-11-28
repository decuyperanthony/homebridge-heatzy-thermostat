import type { DeviceStore } from './device-store.js';
import type { Command } from './domain/homekit.js';
import type { HeatzyClient } from './heatzy/client.js';
import type { HeatzyError } from './heatzy/errors.js';
import { ok, type Result } from './result.js';

/**
 * Sends commands one after the other and stops at the first failure. Polling leaves the module
 * alone meanwhile, so Apple Home does not flicker back to the previous mode.
 */
export const runCommands = async ({
  client,
  store,
  did,
  commands,
}: {
  readonly client: Pick<HeatzyClient, 'send'>;
  readonly store: DeviceStore;
  readonly did: string;
  readonly commands: readonly Command[];
}): Promise<Result<void, HeatzyError>> => {
  store.beginAction(did);
  for (const command of commands) {
    const result = await client.send({ did, command });
    if (!result.ok) {
      return result;
    }
    store.recordCommand(did, command);
  }
  return ok(undefined);
};

export const describeCommand = (command: Command): string =>
  command.kind === 'set-mode'
    ? `mode ${command.mode}`
    : `Heatzy programme ${command.on ? 'on' : 'off'}`;
