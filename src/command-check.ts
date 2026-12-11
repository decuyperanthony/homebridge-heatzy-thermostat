import { describeCommand, runCommands } from './commands.js';
import type { DeviceSnapshot, DeviceStore } from './device-store.js';
import type { Command } from './domain/homekit.js';
import type { HeatzyClient, HeatzyDevice } from './heatzy/client.js';
import type { Log } from './homebridge.js';

/** Time left to the module to apply a command before we read it back. */
export const CHECK_DELAY_MS = 20_000;
const MAX_RESENDS = 2;

type Pending = { readonly commands: readonly Command[]; readonly resendsLeft: number };

/** True when the module reports what the commands asked for. */
const isApplied = ({
  commands,
  reading,
}: {
  readonly commands: readonly Command[];
  readonly reading: DeviceSnapshot;
}): boolean => {
  const wanted = commands.reduce<Partial<DeviceSnapshot>>(
    (state, command) =>
      command.kind === 'set-mode'
        ? { ...state, mode: command.mode }
        : { ...state, programmeOn: command.on },
    {},
  );
  const programmeMatches =
    wanted.programmeOn === undefined || reading.programmeOn === wanted.programmeOn;
  // A running programme picks the mode itself.
  const modeMatches =
    wanted.programmeOn === true || wanted.mode === undefined || reading.mode === wanted.mode;
  return programmeMatches && modeMatches;
};

/**
 * The cloud answers 200 even when a module drops a command, for example two writes a few
 * seconds apart. So read the module back a moment later, and send again if it did not obey.
 */
export class CommandCheck {
  readonly #client: Pick<HeatzyClient, 'send' | 'getReading'>;
  readonly #store: DeviceStore;
  readonly #device: HeatzyDevice;
  readonly #log: Log;
  readonly #delayMs: number;
  /** Runs a task in turn with the commands of this module. */
  readonly #enqueue: (task: () => Promise<void>) => Promise<void>;
  #timer: NodeJS.Timeout | undefined;
  /** Bumped by each newer command, so an older check never undoes it. */
  #generation = 0;

  constructor({
    client,
    store,
    device,
    log,
    delayMs,
    enqueue,
  }: {
    readonly client: Pick<HeatzyClient, 'send' | 'getReading'>;
    readonly store: DeviceStore;
    readonly device: HeatzyDevice;
    readonly log: Log;
    readonly delayMs: number;
    readonly enqueue: (task: () => Promise<void>) => Promise<void>;
  }) {
    this.#client = client;
    this.#store = store;
    this.#device = device;
    this.#log = log;
    this.#delayMs = delayMs;
    this.#enqueue = enqueue;
  }

  watch(commands: readonly Command[]): void {
    this.cancel();
    this.#schedule({ commands, resendsLeft: MAX_RESENDS });
  }

  cancel(): void {
    this.#generation += 1;
    clearTimeout(this.#timer);
  }

  #schedule(pending: Pending): void {
    const generation = this.#generation;
    this.#timer = setTimeout(() => {
      void this.#enqueue(async () => {
        if (generation === this.#generation) {
          await this.#verify(pending);
        }
      });
    }, this.#delayMs);
    this.#timer.unref();
  }

  async #verify({ commands, resendsLeft }: Pending): Promise<void> {
    const { did, name } = this.#device;
    const reading = await this.#client.getReading(did);
    if (reading.ok && isApplied({ commands, reading: reading.value })) {
      return;
    }
    const label = commands.map(describeCommand).join(', then ');
    if (resendsLeft === 0) {
      this.#log.warn(`"${name}": could not confirm ${label}, giving up.`);
      return;
    }
    // An unreadable module is only checked again later: we do not know that it disobeyed.
    if (reading.ok) {
      this.#log.warn(`"${name}" did not apply ${label}, sending it again.`);
      await runCommands({ client: this.#client, store: this.#store, did, commands });
    }
    this.#schedule({ commands, resendsLeft: resendsLeft - 1 });
  }
}
