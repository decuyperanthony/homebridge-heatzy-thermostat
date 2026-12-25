import { describeError } from './describe-error.js';
import type { Log } from './homebridge.js';
import type { ReadAttribute } from './room-temperature.js';

/** A Matter contact sensor (for example an IKEA MYGGBETT) on the window of a radiator's room. */
export type WindowSensorTarget = {
  readonly did: string;
  readonly nodeId: number;
  readonly endpoint: number;
};

const BOOLEAN_STATE_CLUSTER = 69;
const STATE_VALUE_ATTRIBUTE = 0;
/** Two readings a minute apart: Apple Home's own automation gets the time to do it first. */
const SHUT_READINGS = 2;

export const contactPath = (endpoint: number): string =>
  [endpoint, BOOLEAN_STATE_CLUSTER, STATE_VALUE_ATTRIBUTE].join('/');

/**
 * A safety net for the window switch. Apple Home tells the plugin once that a window was shut: the
 * news is lost if Homebridge is restarting then, and the radiator would stay off. The sensor's
 * own state cannot be missed. It only ever puts the heating back, it never cuts it.
 */
export class WindowSensorPoller {
  readonly #read: ReadAttribute;
  readonly #targets: () => readonly WindowSensorTarget[];
  readonly #intervalMs: number;
  readonly #log: Log;
  readonly #onShut: (did: string) => void;
  /** did → readings in a row that saw the window shut. */
  readonly #shutReadings = new Map<string, number>();
  #timer: NodeJS.Timeout | undefined;
  #stopped = false;

  constructor({
    read,
    targets,
    intervalMs,
    log,
    onShut,
  }: {
    readonly read: ReadAttribute;
    readonly targets: () => readonly WindowSensorTarget[];
    readonly intervalMs: number;
    readonly log: Log;
    readonly onShut: (did: string) => void;
  }) {
    this.#read = read;
    this.#targets = targets;
    this.#intervalMs = intervalMs;
    this.#log = log;
    this.#onShut = onShut;
  }

  /** Reads once, then keeps reading until stop(). Never rejects. */
  start(): void {
    void this.#tick();
  }

  stop(): void {
    this.#stopped = true;
    clearTimeout(this.#timer);
  }

  async pollOnce(): Promise<void> {
    for (const { did, nodeId, endpoint } of this.#targets()) {
      // True while the contact is closed. Anything else is an open window or a silent sensor.
      const isShut = (await this.#read({ nodeId, path: contactPath(endpoint) })) === true;
      const readings = isShut ? (this.#shutReadings.get(did) ?? 0) + 1 : 0;
      this.#shutReadings.set(did, readings);
      if (readings >= SHUT_READINGS) {
        this.#onShut(did);
      }
    }
  }

  async #tick(): Promise<void> {
    try {
      await this.pollOnce();
    } catch (error) {
      this.#log.error(`Unexpected error while reading the window sensors: ${describeError(error)}`);
    }
    if (!this.#stopped) {
      this.#timer = setTimeout(() => void this.#tick(), this.#intervalMs);
      this.#timer.unref();
    }
  }
}
