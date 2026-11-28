import type { Service } from 'homebridge';
import type { DeviceSnapshot } from '../device-store.js';
import {
  currentStateFor,
  HeatingCooling,
  isTargetState,
  planTargetChange,
  targetStateFor,
} from '../domain/homekit.js';
import { nominalTemperature } from '../domain/pilot-mode.js';
import { invalidValue } from './hap-status.js';
import type { ServiceContext } from './types.js';

/** The lowest target temperature HomeKit accepts here, also the frost-protection temperature. */
const MIN_TARGET_TEMPERATURE = 7;

/**
 * A module as a HomeKit thermostat: Chauffer = Confort, Refroidir = Eco, Auto = Heatzy
 * programme, Éteint = Off. The temperatures are display only: fil pilote has no sensor.
 */
export class ThermostatService {
  readonly #context: ServiceContext;
  readonly #service: Service;
  readonly #comfortTemperature: number;

  constructor(context: ServiceContext, { comfortTemperature }: { comfortTemperature: number }) {
    const { hap, accessory, name, read, lastKnown, execute, refreshSoon } = context;
    const { Characteristic, Service } = hap;
    this.#context = context;
    this.#comfortTemperature = comfortTemperature;
    this.#service =
      accessory.getService(Service.Thermostat) ?? accessory.addService(Service.Thermostat, name);

    this.#service
      .getCharacteristic(Characteristic.CurrentHeatingCoolingState)
      .onGet(() => currentStateFor(read().mode));

    this.#service
      .getCharacteristic(Characteristic.TargetHeatingCoolingState)
      .setProps({ validValues: Object.values(HeatingCooling) })
      .onGet(() => targetStateFor(read()))
      .onSet(async (value) => {
        if (!isTargetState(value)) {
          throw invalidValue(hap);
        }
        // Unknown programme state: stop it anyway, so it cannot override the new mode.
        const programmeOn = lastKnown()?.programmeOn ?? true;
        await execute(planTargetChange({ target: value, programmeOn }));
      });

    this.#service
      .getCharacteristic(Characteristic.CurrentTemperature)
      .setProps({ minValue: 0, maxValue: 40, minStep: 0.5 })
      .onGet(() => this.#temperature(read()));

    this.#service
      .getCharacteristic(Characteristic.TargetTemperature)
      .setProps({ minValue: MIN_TARGET_TEMPERATURE, maxValue: 30, minStep: 0.5 })
      .onGet(() => this.#targetTemperature(read()))
      .onSet(() => {
        // The radiator's own dial sets Confort: ignore the change and show the nominal value again.
        refreshSoon(1000);
      });

    this.#service
      .getCharacteristic(Characteristic.TemperatureDisplayUnits)
      .onGet(() => Characteristic.TemperatureDisplayUnits.CELSIUS)
      .onSet(() => undefined);
  }

  refresh(snapshot: DeviceSnapshot): void {
    const { Characteristic } = this.#context.hap;
    this.#service
      .updateCharacteristic(
        Characteristic.CurrentHeatingCoolingState,
        currentStateFor(snapshot.mode),
      )
      .updateCharacteristic(Characteristic.TargetHeatingCoolingState, targetStateFor(snapshot))
      .updateCharacteristic(Characteristic.CurrentTemperature, this.#temperature(snapshot))
      .updateCharacteristic(Characteristic.TargetTemperature, this.#targetTemperature(snapshot));
  }

  #temperature({ mode }: DeviceSnapshot): number {
    return nominalTemperature({ mode, comfortTemperature: this.#comfortTemperature });
  }

  #targetTemperature(snapshot: DeviceSnapshot): number {
    return Math.max(MIN_TARGET_TEMPERATURE, this.#temperature(snapshot));
  }
}
