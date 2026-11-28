import type { HAP, PlatformAccessory } from 'homebridge';
import type { DeviceSnapshot } from '../device-store.js';
import type { Command } from '../domain/homekit.js';

/** What a HomeKit service of a module needs from the accessory that owns it. */
export type ServiceContext = {
  readonly hap: HAP;
  readonly accessory: PlatformAccessory;
  readonly name: string;
  /** The fresh state, or throws "No response". For HomeKit reads. */
  readonly read: () => DeviceSnapshot;
  /** The last state ever read, or null. For planning writes even when the state is stale. */
  readonly lastKnown: () => DeviceSnapshot | null;
  /** Sends the commands; throws "No response" if the cloud refuses them. */
  readonly execute: (commands: readonly Command[]) => Promise<void>;
  /** Pushes the stored state back to Apple Home a moment later. */
  readonly refreshSoon: (delayMs?: number) => void;
};
