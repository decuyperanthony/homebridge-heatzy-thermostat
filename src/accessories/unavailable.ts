import type { HAP, PlatformAccessory } from 'homebridge';
import { noResponse } from './hap-status.js';

/**
 * Makes cached accessories answer "No response" while the plugin cannot run (missing or invalid
 * config). Without handlers, HomeKit would show the cached values and accept taps that do nothing.
 */
export const markUnavailable = (hap: HAP, accessories: readonly PlatformAccessory[]): void => {
  for (const accessory of accessories) {
    for (const service of accessory.services) {
      if (service.UUID === hap.Service.AccessoryInformation.UUID) {
        continue;
      }
      for (const characteristic of service.characteristics) {
        characteristic.onGet(() => {
          throw noResponse(hap);
        });
        // "pw" is Perms.PAIRED_WRITE, a const enum that cannot be read at runtime here.
        if (characteristic.props.perms.map(String).includes('pw')) {
          characteristic.onSet(() => {
            throw noResponse(hap);
          });
        }
      }
    }
  }
};
