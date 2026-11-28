import type { Command } from './domain/homekit.js';
import type { PilotMode } from './domain/pilot-mode.js';
import type { HeatzyDevice } from './heatzy/client.js';

export type DeviceSnapshot = {
  /** null until the first reading, or when the module reports a mode we do not know. */
  readonly mode: PilotMode | null;
  readonly programmeOn: boolean;
};

type Entry = {
  readonly device: HeatzyDevice;
  readonly snapshot: DeviceSnapshot;
  readonly lastOkAt: number;
  readonly lastActionAt: number;
};

/** After a command, polling leaves the module alone this long: the cloud may still lag behind. */
const ACTION_GRACE_MS = 15_000;

const applyCommand = (snapshot: DeviceSnapshot, command: Command): DeviceSnapshot =>
  command.kind === 'set-mode'
    ? { ...snapshot, mode: command.mode }
    : { ...snapshot, programmeOn: command.on };

/** What the plugin knows about each module, and how fresh it is. */
export class DeviceStore {
  readonly #entries = new Map<string, Entry>();
  readonly #staleAfterMs: number;
  readonly #now: () => number;

  constructor({ staleAfterMs, now = Date.now }: { staleAfterMs: number; now?: () => number }) {
    this.#staleAfterMs = staleAfterMs;
    this.#now = now;
  }

  track(device: HeatzyDevice): void {
    const entry = this.#entries.get(device.did);
    this.#entries.set(device.did, {
      device,
      snapshot: entry?.snapshot ?? { mode: null, programmeOn: false },
      lastOkAt: entry?.lastOkAt ?? Number.NEGATIVE_INFINITY,
      lastActionAt: entry?.lastActionAt ?? Number.NEGATIVE_INFINITY,
    });
  }

  forget(did: string): void {
    this.#entries.delete(did);
  }

  devices(): readonly HeatzyDevice[] {
    return [...this.#entries.values()].map((entry) => entry.device);
  }

  /** The last known state, or null when too old to trust: Apple Home then shows "No response". */
  read(did: string): DeviceSnapshot | null {
    const entry = this.#entries.get(did);
    return entry && this.#now() - entry.lastOkAt <= this.#staleAfterMs ? entry.snapshot : null;
  }

  /** The last state ever read, however old, or null if the module never answered. */
  lastKnown(did: string): DeviceSnapshot | null {
    const entry = this.#entries.get(did);
    return entry && Number.isFinite(entry.lastOkAt) ? entry.snapshot : null;
  }

  /** True while a command runs or just ran: a poll must not overwrite it with an older reading. */
  isBusy(did: string): boolean {
    const entry = this.#entries.get(did);
    return entry !== undefined && this.#now() - entry.lastActionAt < ACTION_GRACE_MS;
  }

  beginAction(did: string): void {
    this.#update(did, () => ({ lastActionAt: this.#now() }));
  }

  /** A successful poll. The reading is dropped if a command started meanwhile. */
  recordReading(did: string, snapshot: DeviceSnapshot): void {
    const busy = this.isBusy(did);
    this.#update(did, () => ({ lastOkAt: this.#now(), ...(busy ? {} : { snapshot }) }));
  }

  /** A command the cloud accepted. */
  recordCommand(did: string, command: Command): void {
    this.#update(did, (entry) => ({
      snapshot: applyCommand(entry.snapshot, command),
      lastOkAt: this.#now(),
      lastActionAt: this.#now(),
    }));
  }

  #update(did: string, change: (entry: Entry) => Partial<Entry>): void {
    const entry = this.#entries.get(did);
    if (entry) {
      this.#entries.set(did, { ...entry, ...change(entry) });
    }
  }
}
