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
   */
  readonly execute: (plan: (state: PlanningState) => readonly Command[]) => Promise<void>;
  /**
   * Someone chose a mode themselves: it wins over what the window switch remembered, so the
   * switch turns off and the next window opening cuts the heating again.
   */
  readonly forgetWindow: () => void;
  /** Pushes the stored state back to Apple Home a moment later. */
  readonly refreshSoon: (delayMs?: number) => void;
};
