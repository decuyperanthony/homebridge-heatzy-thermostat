import type { HAP, PlatformAccessory } from 'homebridge';
import type { DeviceSnapshot } from '../device-store.js';
import type { Command } from '../domain/homekit.js';
import type { PilotMode } from '../domain/pilot-mode.js';

/** What a plan of commands may depend on. */
export type PlanningState = {
  /** True when unknown: stopping a programme that is not running is harmless. */
  readonly programmeOn: boolean;
  /** The last mode read or sent, or null if the module never reported one. */
  readonly mode: PilotMode | null;
};

/** What a HomeKit service of a module needs from the accessory that owns it. */
export type ServiceContext = {
  readonly hap: HAP;
  readonly accessory: PlatformAccessory;
  readonly name: string;
  /** The fresh state, or throws "No response". For HomeKit reads. */
  readonly read: () => DeviceSnapshot;
  /**
   * Plans and sends commands, one plan at a time per module: the plan sees the state left by
   * the previous one, so the last tap always wins. Throws "No response" if the cloud refuses.
   * `retry` is for commands nobody is waiting for: their failures stay out of the error log.
   */
  readonly execute: (
    plan: (state: PlanningState) => readonly Command[],
    options?: { readonly retry?: boolean },
  ) => Promise<void>;
  /**
   * The state someone last asked for, which the cloud may not show yet. Null if nothing is known:
   * the module was neither read nor commanded since the start.
   */
  readonly intended: () => DeviceSnapshot | null;
  /** True when the cloud still shows an older state long after the last command. */
  readonly isOverdue: () => boolean;
  /** Writes the accessory's context to disk now, so it survives a power cut. */
  readonly persist: () => void;
  /**
   * Someone chose a mode themselves: it wins over what the window switch remembered, so the
   * switch turns off and the next window opening cuts the heating again.
   */
  readonly forgetWindow: () => void;
  /** Pushes the stored state back to Apple Home a moment later. */
  readonly refreshSoon: (delayMs?: number) => void;
};
