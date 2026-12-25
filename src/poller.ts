import { describeError } from './describe-error.js';
import type { DeviceStore } from './device-store.js';
import type { PilotMode } from './domain/pilot-mode.js';
import type { HeatzyClient, HeatzyDevice } from './heatzy/client.js';
import type { HeatzyError } from './heatzy/errors.js';
import type { Log } from './homebridge.js';

/** Short: after a power cut the radiators must be back soon after the internet is. */
const MAX_BACKOFF_MS = 2 * 60_000;

/** Delay before the next round: doubles after each round where every module failed. */
export const nextPollDelay = ({
  intervalMs,
  failedRounds,
}: {
  readonly intervalMs: number;
  readonly failedRounds: number;
}): number => Math.min(intervalMs * 2 ** failedRounds, Math.max(MAX_BACKOFF_MS, intervalMs));

export type PollRound = { readonly succeeded: number; readonly failed: number };

/**
 * Reads every module at a steady pace, because a change made on the radiator or in the Heatzy
 * app is not pushed to us. Backs off while the cloud is down and logs changes, not every failure.
 */
export class Poller {
  readonly #client: Pick<HeatzyClient, 'getReading'>;
  readonly #store: DeviceStore;
  readonly #intervalMs: number;
  readonly #log: Log;
  readonly #onUpdate: (did: string) => void;
  readonly #failing = new Set<string>();
  readonly #warnedUnknownMode = new Set<string>();
  /** did → last mode seen, to log changes only. */
  readonly #lastMode = new Map<string, PilotMode>();
  #failedRounds = 0;
  #timer: NodeJS.Timeout | undefined;
  #stopped = false;

  constructor({
    client,
    store,
    intervalMs,
    log,
    onUpdate,
  }: {
    readonly client: Pick<HeatzyClient, 'getReading'>;
    readonly store: DeviceStore;
    readonly intervalMs: number;
    readonly log: Log;
    readonly onUpdate: (did: string) => void;
  }) {
    this.#client = client;
    this.#store = store;
    this.#intervalMs = intervalMs;
    this.#log = log;
    this.#onUpdate = onUpdate;
  }

  /** Polls once, then keeps polling until stop(). Never rejects. */
  async start(): Promise<void> {
    await this.#tick();
  }

  stop(): void {
    this.#stopped = true;
    clearTimeout(this.#timer);
  }

  async pollOnce(): Promise<PollRound> {
    let succeeded = 0;
    let failed = 0;
    for (const device of this.#store.devices()) {
      if (this.#store.isBusy(device.did)) {
        continue; // A command is running or just ran: its result is fresher than a reading.
      }
      const reading = await this.#client.getReading(device.did);
      if (!reading.ok) {
        failed += 1;
        this.#reportFailure(device, reading.error);
        continue;
      }
      succeeded += 1;
      this.#reportRecovery(device);
      const { mode, rawMode, programmeOn } = reading.value;
      this.#store.recordReading(device.did, { mode, programmeOn });
      if (mode === null) {
        this.#warnUnknownMode(device, rawMode);
      }
      // What the store kept, not the raw answer: the cloud repeats old modes after a command.
      const kept = this.#store.lastKnown(device.did)?.mode ?? null;
      if (kept !== null) {
        this.#reportMode(device, kept);
      }
      this.#onUpdate(device.did);
    }
    return { succeeded, failed };
  }

  async #tick(): Promise<void> {
    if (this.#stopped) {
      return;
    }
    const round = await this.pollOnce().catch((error: unknown): PollRound => {
      this.#log.error(`Unexpected error while reading the Heatzy modules: ${describeError(error)}`);
      return { succeeded: 0, failed: 1 };
    });
    this.#failedRounds = round.failed > 0 && round.succeeded === 0 ? this.#failedRounds + 1 : 0;
    this.#scheduleNext();
  }

  #scheduleNext(): void {
    if (this.#stopped) {
      return; // stop() was called during the round.
    }
    const delay = nextPollDelay({ intervalMs: this.#intervalMs, failedRounds: this.#failedRounds });
    this.#timer = setTimeout(() => void this.#tick(), delay);
    this.#timer.unref();
  }

  #reportFailure(device: HeatzyDevice, error: HeatzyError): void {
    if (this.#failing.has(device.did)) {
      this.#log.debug(`"${device.name}" still unreachable: ${error.message}`);
      return;
    }
    this.#failing.add(device.did);
    this.#log.warn(
      `Cannot read "${device.name}": ${error.message}. Apple Home keeps the last known state for a few minutes, then shows "No response".`,
    );
  }

  #reportRecovery(device: HeatzyDevice): void {
    if (this.#failing.delete(device.did)) {
      this.#log.info(`"${device.name}" answers again.`);
    }
  }

  /** One info line per change (and one at startup), so the log tells when a radiator switched. */
  #reportMode(device: HeatzyDevice, mode: PilotMode): void {
    const previous = this.#lastMode.get(device.did);
    if (previous === mode) {
      return;
    }
    this.#lastMode.set(device.did, mode);
    this.#log.info(
      previous === undefined
        ? `Mode of "${device.name}": ${mode}`
        : `Mode of "${device.name}": ${previous} -> ${mode}`,
    );
  }

  #warnUnknownMode(device: HeatzyDevice, rawMode: string | number | null): void {
    if (!this.#warnedUnknownMode.has(device.did)) {
      this.#warnedUnknownMode.add(device.did);
      this.#log.warn(
        `"${device.name}" reports an unknown mode (${String(rawMode)}). Heatzy Pilote V1 modules are not supported.`,
      );
    }
  }
}
