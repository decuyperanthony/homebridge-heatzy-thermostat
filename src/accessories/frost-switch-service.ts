import type { Service } from 'homebridge';
import type { DeviceSnapshot } from '../device-store.js';
import { planFrostChange } from '../domain/homekit.js';
import type { ServiceContext } from './types.js';

/** Service subtype, stable so the switch keeps its room and scenes in Apple Home. */
export const FROST_SUBTYPE = 'frost';

/** Optional "Hors-gel" switch: on is frost protection, off goes back to Eco. */
export class FrostSwitchService {
  readonly #context: ServiceContext;
  readonly #service: Service;

  private constructor(context: ServiceContext, service: Service) {
    const { hap, read, execute, forgetWindow } = context;
    this.#context = context;
    this.#service = service;
    this.#service
      .getCharacteristic(hap.Characteristic.On)
      .onGet(() => read().mode === 'frost')
      .onSet(async (value) => {
        const on = value === true || value === 1;
        await execute(({ programmeOn }) => planFrostChange({ on, programmeOn }));
        forgetWindow();
      });
  }

  /** Adds the switch when enabled, and removes a cached one when the option was turned off. */
  static sync(
    context: ServiceContext,
    { enabled }: { enabled: boolean },
  ): FrostSwitchService | null {
    const { hap, accessory, name } = context;
    const existing = accessory.getServiceById(hap.Service.Switch, FROST_SUBTYPE);
    if (!enabled) {
      if (existing) {
        accessory.removeService(existing);
      }
      return null;
    }
    const label = `${name} Hors-gel`;
    const service = existing ?? accessory.addService(hap.Service.Switch, label, FROST_SUBTYPE);
    // Without a configured name, Apple Home shows the accessory name for every service.
    service.addOptionalCharacteristic(hap.Characteristic.ConfiguredName);
    service.setCharacteristic(hap.Characteristic.ConfiguredName, label);
    return new FrostSwitchService(context, service);
  }

  refresh(snapshot: DeviceSnapshot): void {
    this.#service.updateCharacteristic(
      this.#context.hap.Characteristic.On,
      snapshot.mode === 'frost',
    );
  }
}
