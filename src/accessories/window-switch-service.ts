import type { Service } from 'homebridge';
import { z } from 'zod';
import type { PilotMode } from '../domain/pilot-mode.js';
import { type BeforeWindow, planWindowClose, planWindowOpen } from '../domain/window.js';
import type { ServiceContext } from './types.js';

/** Service subtype, stable so the switch keeps its room and automations in Apple Home. */
export const WINDOW_SUBTYPE = 'window';

/** Where the state of the radiator before the window opened is kept, in the accessory cache. */
const BEFORE_WINDOW_KEY = 'beforeWindow';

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

/**
 * Optional "Chauffage coupé (fenêtre)" switch, for an automation on a window sensor. On remembers the mode,
 * then turns the radiator off; off puts the remembered mode back. The memory survives a restart,
 * and is dropped when someone picks a mode themselves.
 */
export class WindowSwitchService {
  readonly #context: ServiceContext;
  readonly #service: Service;

  private constructor(context: ServiceContext, service: Service) {
    const { hap, execute } = context;
    this.#context = context;
    this.#service = service;
    this.#service
      .getCharacteristic(hap.Characteristic.On)
      .onGet(() => this.#stored() !== null)
      .onSet(async (value) => {
        const open = value === true || value === 1;
        let rollback: (() => void) | undefined;
        try {
          await execute((state) => {
            const before = this.#stored();
            if (open) {
              if (before !== null) {
                return []; // Already open: keep the first memory, not the "off" we set since.
              }
              this.#save({ mode: state.mode, programmeOn: state.programmeOn });
              rollback = () => {
                this.#save(null);
              };
              return planWindowOpen(state);
            }
            if (before === null) {
              return []; // Nothing remembered: leave the radiator as it is.
            }
            this.#save(null);
            rollback = () => {
              this.#save(before);
            };
            return planWindowClose(before);
          });
        } catch (error) {
          rollback?.();
          throw error;
        }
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
      return null;
    }
    const label = `${name} Chauffage coupé (fenêtre)`;
    const service = existing ?? accessory.addService(hap.Service.Switch, label, WINDOW_SUBTYPE);
    // Without a configured name, Apple Home shows the accessory name for every service.
    service.addOptionalCharacteristic(hap.Characteristic.ConfiguredName);
    service.setCharacteristic(hap.Characteristic.ConfiguredName, label);
    return new WindowSwitchService(context, service);
  }

  /** Drops the remembered mode and shows the switch off, without touching the radiator. */
  forget(): void {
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

  #stored(): BeforeWindow | null {
    const parsed = beforeWindowSchema.safeParse(this.#context.accessory.context[BEFORE_WINDOW_KEY]);
    return parsed.success ? parsed.data : null;
  }

  #save(before: BeforeWindow | null): void {
    const { context } = this.#context.accessory;
    // undefined is dropped when Homebridge writes the cache, and reads back as "nothing".
    context[BEFORE_WINDOW_KEY] = before ?? undefined;
  }
}
