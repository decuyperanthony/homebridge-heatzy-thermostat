import type { API, Logging } from 'homebridge';

/** The slices of the Homebridge API this plugin uses, so tests can provide small fakes. */

export type Log = Pick<Logging, 'debug' | 'info' | 'warn' | 'error'>;

export type PluginApi = Pick<
  API,
  | 'hap'
  | 'platformAccessory'
  | 'registerPlatformAccessories'
  | 'updatePlatformAccessories'
  | 'unregisterPlatformAccessories'
>;

export type PlatformApi = PluginApi & {
  on(event: 'didFinishLaunching' | 'shutdown', listener: () => void): unknown;
};
