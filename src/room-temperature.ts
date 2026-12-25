import type { Log } from './homebridge.js';

/** A Matter temperature sensor (for example an IKEA TIMMERFLOTTE) that tells how warm a room is. */
export type RoomSensorTarget = {
  readonly did: string;
  readonly nodeId: number;
  readonly endpoint: number;
};

/** Reads one attribute of a Matter node. Resolves to undefined when it cannot, never rejects. */
export type ReadAttribute = (options: {
  readonly nodeId: number;
  readonly path: string;
}) => Promise<unknown>;

const TEMPERATURE_MEASUREMENT_CLUSTER = 1026;
const MEASURED_VALUE_ATTRIBUTE = 0;
/** What a room can plausibly measure: anything else is a broken sensor, not a temperature. */
const MIN_CELSIUS = -20;
const MAX_CELSIUS = 60;
const READ_TIMEOUT_MS = 20_000;

export const temperaturePath = (endpoint: number): string =>
  [endpoint, TEMPERATURE_MEASUREMENT_CLUSTER, MEASURED_VALUE_ATTRIBUTE].join('/');

/** Matter reports hundredths of a degree. Null for anything that is not a believable temperature. */
export const celsiusFromMatter = (raw: unknown): number | null => {
  if (typeof raw !== 'number' || !Number.isFinite(raw)) {
    return null;
  }
  const celsius = raw / 100;
  return celsius >= MIN_CELSIUS && celsius <= MAX_CELSIUS ? Math.round(celsius * 10) / 10 : null;
};

/** The last room temperature of each module, forgotten when too old to trust. */
export class RoomTemperatures {
  readonly #values = new Map<string, { readonly celsius: number; readonly at: number }>();
  readonly #staleAfterMs: number;
  readonly #now: () => number;

  constructor({ staleAfterMs, now = Date.now }: { staleAfterMs: number; now?: () => number }) {
    this.#staleAfterMs = staleAfterMs;
    this.#now = now;
  }

  record(did: string, celsius: number): void {
    this.#values.set(did, { celsius, at: this.#now() });
  }

  /** The temperature of the room, or null: the caller then shows what it showed before. */
  read(did: string): number | null {
    const value = this.#values.get(did);
    return value !== undefined && this.#now() - value.at <= this.#staleAfterMs
      ? value.celsius
      : null;
  }
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null;

/**
 * Talks to a matter-server (the one of the Home Assistant / python-matter-server family). Reads what the server
 * remembers of the node, which the sensor itself keeps fresh, and never `read_attribute`: that wakes a battery sensor
 * at every poll and takes 4 to 15 seconds. A node that is gone gives undefined, not its last value.
 */
export const matterServerReader =
  (url: string): ReadAttribute =>
  ({ nodeId, path }) =>
    new Promise((resolve) => {
      let socket: WebSocket;
      try {
        socket = new WebSocket(url);
      } catch {
        resolve(undefined);
        return;
      }
      const done = (value: unknown): void => {
        clearTimeout(timer);
        socket.close();
        resolve(value);
      };
      const timer = setTimeout(() => {
        done(undefined);
      }, READ_TIMEOUT_MS);
      socket.addEventListener('error', () => {
        done(undefined);
      });
      socket.addEventListener('message', (event: MessageEvent) => {
        let message: unknown;
        try {
          message = JSON.parse(String(event.data));
        } catch {
          return;
        }
        if (!isRecord(message)) {
          return;
        }
        if ('schema_version' in message) {
          socket.send(
            JSON.stringify({
              message_id: 'read',
              command: 'get_node',
              args: { node_id: nodeId },
            }),
          );
          return;
        }
        if (message['message_id'] === 'read') {
          const node = message['result'];
          const attributes =
            isRecord(node) && node['available'] === true ? node['attributes'] : null;
          done(isRecord(attributes) ? attributes[path] : undefined);
        }
      });
    });

/** Reads every configured sensor at a steady pace. Logs when a sensor stops answering, and when it is back. */
export class RoomTemperaturePoller {
  readonly #read: ReadAttribute;
  readonly #temperatures: RoomTemperatures;
  readonly #targets: () => readonly RoomSensorTarget[];
  readonly #intervalMs: number;
  readonly #log: Log;
  readonly #onUpdate: (did: string) => void;
  readonly #failing = new Set<string>();
  #timer: NodeJS.Timeout | undefined;
  #stopped = false;

  constructor({
    read,
    temperatures,
    targets,
    intervalMs,
    log,
    onUpdate,
  }: {
    readonly read: ReadAttribute;
    readonly temperatures: RoomTemperatures;
    readonly targets: () => readonly RoomSensorTarget[];
    readonly intervalMs: number;
    readonly log: Log;
    readonly onUpdate: (did: string) => void;
  }) {
    this.#read = read;
    this.#temperatures = temperatures;
    this.#targets = targets;
    this.#intervalMs = intervalMs;
    this.#log = log;
    this.#onUpdate = onUpdate;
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
      const celsius = celsiusFromMatter(
        await this.#read({ nodeId, path: temperaturePath(endpoint) }),
      );
      if (celsius === null) {
        if (!this.#failing.has(did)) {
          this.#failing.add(did);
          this.#log.warn(
            `No room temperature from Matter node ${String(nodeId)}: the radiator shows its mode's temperature until it answers.`,
          );
        }
        continue;
      }
      if (this.#failing.delete(did)) {
        this.#log.info(
          `Room temperature of Matter node ${String(nodeId)} is back: ${String(celsius)} °C.`,
        );
      }
      this.#temperatures.record(did, celsius);
      this.#onUpdate(did);
    }
  }

  async #tick(): Promise<void> {
    try {
      await this.pollOnce();
    } catch (error) {
      this.#log.error(
        `Unexpected error while reading the room temperatures: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
    if (!this.#stopped) {
      this.#timer = setTimeout(() => void this.#tick(), this.#intervalMs);
      this.#timer.unref();
    }
  }
}
