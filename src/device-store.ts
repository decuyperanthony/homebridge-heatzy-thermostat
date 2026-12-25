import type { Command } from './domain/homekit.js';
import type { PilotMode } from './domain/pilot-mode.js';
import type { HeatzyDevice } from './heatzy/client.js';

export type DeviceSnapshot = {
  /** null until the first reading, or when the module reports a mode we do not know. */
  readonly mode: PilotMode | null;
  readonly programmeOn: boolean;
};

/** What our last command should lead to, until the cloud has shown it for good. */
type Expectation = {
  readonly snapshot: DeviceSnapshot;
  /** The states our recent commands replaced: the cloud can still report one of them for a while. */
  readonly replaced: readonly DeviceSnapshot[];
  /** True once the cloud reported the expected state. */
  readonly seen: boolean;
};

type Entry = {
  readonly device: HeatzyDevice;
  readonly snapshot: DeviceSnapshot;
  readonly expected: Expectation | null;
  readonly lastOkAt: number;
  readonly lastActionAt: number;
};

/** After a command, polling leaves the module alone this long: the cloud may still lag behind. */
const ACTION_GRACE_MS = 15_000;

/**
 * The cloud usually confirms a command within a minute, and took 7 minutes at worst (25/12/2026).
 * Meanwhile it repeats the state from before the command, which is not a change made by someone.
 */
export const CLOUD_LAG_MS = 5 * 60_000;

const isSame = (a: DeviceSnapshot, b: DeviceSnapshot): boolean =>
  a.mode === b.mode && a.programmeOn === b.programmeOn;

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
      expected: entry?.expected ?? null,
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

  /** The name of a module, as last listed by the Heatzy account. */
  nameOf(did: string): string | null {
    return this.#entries.get(did)?.device.name ?? null;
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

  /**
   * The state someone last asked for: our last command, even when the cloud still shows the state
   * from before it. Null if nothing was ever read nor sent.
   */
  intended(did: string): DeviceSnapshot | null {
    return this.#entries.get(did)?.expected?.snapshot ?? this.lastKnown(did);
  }

  /** True when the cloud still shows an older state long after our last command. */
  isOverdue(did: string): boolean {
    const entry = this.#entries.get(did);
    return (
      entry?.expected !== undefined &&
      entry.expected !== null &&
      !entry.expected.seen &&
      this.#now() - entry.lastActionAt >= CLOUD_LAG_MS
    );
  }

  /** True while a command runs or just ran: a poll must not overwrite it with an older reading. */
  isBusy(did: string): boolean {
    const entry = this.#entries.get(did);
    return entry !== undefined && this.#now() - entry.lastActionAt < ACTION_GRACE_MS;
  }

  beginAction(did: string): void {
    this.#update(did, () => ({ lastActionAt: this.#now() }));
  }

  /**
   * A successful poll. The reading is dropped if a command started meanwhile, or if it only
   * repeats a state that a recent command replaced.
   */
  recordReading(did: string, snapshot: DeviceSnapshot): void {
    const busy = this.isBusy(did);
    this.#update(did, (entry) => ({
      lastOkAt: this.#now(),
      ...(busy ? {} : this.#judge(entry, snapshot)),
    }));
  }

  #judge(entry: Entry, reading: DeviceSnapshot): Partial<Entry> {
    const { expected } = entry;
    if (expected === null) {
      return { snapshot: reading };
    }
    const settling = this.#now() - entry.lastActionAt < CLOUD_LAG_MS;
    if (isSame(reading, expected.snapshot)) {
      // Kept while it settles: after quick changes, the cloud may still go through older states.
      return { snapshot: reading, expected: settling ? { ...expected, seen: true } : null };
    }
    if (expected.replaced.some((state) => isSame(state, reading))) {
      return settling ? {} : { snapshot: reading, ...(expected.seen ? { expected: null } : {}) };
    }
    return { snapshot: reading, expected: null }; // Someone changed it on the radiator or in the Heatzy app.
  }

  /** A command the cloud accepted. */
  recordCommand(did: string, command: Command): void {
    this.#update(did, (entry) => {
      const snapshot = applyCommand(entry.snapshot, command);
      const replaced = [...(entry.expected?.replaced ?? []), entry.snapshot];
      return {
        snapshot,
        expected: {
          snapshot,
          replaced: replaced.filter(
            (state, index) =>
              !isSame(state, snapshot) &&
              replaced.findIndex((other) => isSame(other, state)) === index,
          ),
          seen: false,
        },
        lastOkAt: this.#now(),
        lastActionAt: this.#now(),
      };
    });
  }

  #update(did: string, change: (entry: Entry) => Partial<Entry>): void {
    const entry = this.#entries.get(did);
    if (entry) {
      this.#entries.set(did, { ...entry, ...change(entry) });
    }
  }
}
