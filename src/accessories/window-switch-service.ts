import type { Service } from 'homebridge';
import { z } from 'zod';
import type { PilotMode } from '../domain/pilot-mode.js';
import { type BeforeWindow, planWindowClose, planWindowOpen } from '../domain/window.js';
import { nameOnce } from './configured-name.js';
import { noResponse } from './hap-status.js';
import type { ServiceContext } from './types.js';

/** Service subtype, stable so the switch keeps its room and automations in Apple Home. */
export const WINDOW_SUBTYPE = 'window';

/** Where the state of the radiator before the window opened is kept, in the accessory cache. */
const BEFORE_WINDOW_KEY = 'beforeWindow';
/** Set while the window is shut but the radiator could not be told yet. */
const SHUT_WANTED_KEY = 'windowShutWanted';

const modeSchema: z.ZodType<PilotMode> = z.enum([
  'comfort',
  'comfort-1',
  'comfort-2',
  'eco',
  'frost',
  'off',
]);

/** The cache is a file on disk: validate it. */
const beforeWindowSchema = z.object({ mode: modeSchema.nullable(), programmeOn: z.boolean() });

const isSameState = (a: BeforeWindow, b: BeforeWindow | null): boolean =>
  a.mode === b?.mode && a.programmeOn === b.programmeOn;

/**
 * Optional "Chauffage coupé (fenêtre)" switch, for an automation on a window sensor. On remembers the mode,
 * then turns the radiator off; off puts the remembered mode back. The memory survives a restart,
 * and is dropped when someone picks a mode themselves.
 *
 * Apple Home sends each change once and never again, so a change the cloud refused is kept in
 * `wanted` and sent at the next reading: a shut window must not leave the radiator off.
 */
export class WindowSwitchService {
  readonly #context: ServiceContext;
  readonly #service: Service;
  /** What the window did that the radiator has not followed yet. */
  #wanted: 'open' | 'shut' | null;
  /** What the last shut window put back, until the cloud confirms it or someone picks a mode. */
  #restored: BeforeWindow | null = null;

  private constructor(context: ServiceContext, service: Service) {
    this.#context = context;
    this.#service = service;
    this.#wanted = context.accessory.context[SHUT_WANTED_KEY] === true ? 'shut' : null;

    this.#service
      .getCharacteristic(context.hap.Characteristic.On)
      .onGet(() => this.#stored() !== null)
      .onSet(async (value) => {
        await (value === true || value === 1 ? this.#open() : this.#shut());
      });
  }

  /** Adds the switch when enabled, and removes a cached one when the option was turned off. */
  static sync(
    context: ServiceContext,
    { enabled }: { enabled: boolean },
  ): WindowSwitchService | null {
    const { hap, accessory, name } = context;
    const existing = accessory.getServiceById(hap.Service.Switch, WINDOW_SUBTYPE);
    if (!enabled) {
      if (existing) {
        accessory.removeService(existing);
      }
      accessory.context[BEFORE_WINDOW_KEY] = undefined;
      accessory.context[SHUT_WANTED_KEY] = undefined;
      return null;
    }
    const label = `${name} Chauffage coupé (fenêtre)`;
    const service = existing ?? accessory.addService(hap.Service.Switch, label, WINDOW_SUBTYPE);
    nameOnce({ hap, service, label });
    return new WindowSwitchService(context, service);
  }

  /** Drops the remembered mode and shows the switch off, without touching the radiator. */
  forget(): void {
    this.#restored = null;
    this.#want(null);
    if (this.#stored() !== null) {
      this.#save(null);
      this.refresh();
    }
  }

  refresh(): void {
    this.#service.updateCharacteristic(
      this.#context.hap.Characteristic.On,
      this.#stored() !== null,
    );
  }

  /** Sends again what the cloud refused, or accepted without following. Rejects if it fails again. */
  async followUp(): Promise<void> {
    if (this.#wanted === 'open') {
      await this.#open({ retry: true });
    } else if (this.#wanted === 'shut') {
      await this.#shut({ retry: true });
    } else if (this.#restored !== null && this.#context.isOverdue()) {
      const before = this.#restored;
      this.#restored = null; // Once is enough: the module may be driven from elsewhere.
      await this.#context.execute(() => planWindowClose(before), { retry: true });
    }
  }

  /** The sensor sees the window shut: a radiator still off because of it missed the news. */
  async onWindowShut(): Promise<void> {
    if (this.#stored() !== null) {
      this.#want('shut');
      await this.followUp();
    } else if (this.#wanted === 'open') {
      this.#want(null); // It opened and shut while the cloud was away: nothing to do any more.
    }
  }

  async #open({ retry = false }: { retry?: boolean } = {}): Promise<void> {
    const { execute, intended, hap } = this.#context;
    const memory: { saved: BeforeWindow | null; previous: BeforeWindow | null } = {
      saved: null,
      previous: null,
    };
    try {
      await execute(
        (state) => {
          if (retry && this.#wanted !== 'open') {
            return []; // Shut, or a mode was chosen, while this waited for its turn.
          }
          const remembered = this.#stored();
          const before = this.#beforeOpening({ now: intended(), remembered });
          if (before === null) {
            throw noResponse(hap); // Cutting now would leave nothing to put back: wait for a reading.
          }
          if (remembered !== null && state.mode === 'off' && !state.programmeOn) {
            return []; // Already cut.
          }
          if (before !== remembered) {
            memory.saved = before;
            memory.previous = remembered;
            this.#save(before);
          }
          return planWindowOpen({ programmeOn: state.programmeOn || before.programmeOn });
        },
        { retry },
      );
    } catch (error) {
      // When the programme was stopped but the mode refused, the memory is still needed.
      if (memory.saved !== null && isSameState(memory.saved, intended())) {
        this.#save(memory.previous);
      }
      this.#want('open');
      throw error;
    }
    this.#restored = null;
    this.#want(null);
  }

  /** The state to put back once the window is shut, or null when it is not known yet. */
  #beforeOpening({
    now,
    remembered,
  }: {
    readonly now: BeforeWindow | null;
    readonly remembered: BeforeWindow | null;
  }): BeforeWindow | null {
    const isHeating =
      now !== null && (now.programmeOn || (now.mode !== null && now.mode !== 'off'));
    if (remembered !== null) {
      // Still on from an earlier opening. A mode picked since, in the Heatzy app, replaces it.
      return isHeating && this.#wanted === null ? now : remembered;
    }
    return isHeating || now?.mode === 'off' ? now : null;
  }

  async #shut({ retry = false }: { retry?: boolean } = {}): Promise<void> {
    const memory: { restored: BeforeWindow | null } = { restored: null };
    try {
      await this.#context.execute(
        () => {
          const before = retry && this.#wanted !== 'shut' ? null : this.#stored();
          memory.restored = before;
          return before === null ? [] : planWindowClose(before); // Nothing remembered: leave it.
        },
        { retry },
      );
    } catch (error) {
      this.#want('shut');
      throw error;
    }
    // Forgotten only now: a power cut in between must not lose it.
    if (memory.restored !== null) {
      this.#save(null);
      this.#restored = memory.restored;
    }
    this.#want(null);
  }

  #stored(): BeforeWindow | null {
    const parsed = beforeWindowSchema.safeParse(this.#context.accessory.context[BEFORE_WINDOW_KEY]);
    return parsed.success ? parsed.data : null;
  }

  #save(before: BeforeWindow | null): void {
    const { context } = this.#context.accessory;
    // undefined is dropped when Homebridge writes the cache, and reads back as "nothing".
    context[BEFORE_WINDOW_KEY] = before ?? undefined;
    this.#context.persist();
  }

  /**
   * Only "shut" is kept across a restart. Cutting the heating long after an opening, when the
   * window may be shut again, would be worse than not cutting it.
   */
  #want(wanted: 'open' | 'shut' | null): void {
    if (this.#wanted === wanted) {
      return;
    }
    const { context } = this.#context.accessory;
    const wasSaved = context[SHUT_WANTED_KEY] === true;
    this.#wanted = wanted;
    context[SHUT_WANTED_KEY] = wanted === 'shut' ? true : undefined;
    if (wasSaved !== (wanted === 'shut')) {
      this.#context.persist();
    }
  }
}
