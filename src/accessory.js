import {
  HK,
  Mode,
  attrsForTargetState,
  currentStateForMode,
  modeToApi,
  nominalTemperature,
  targetStateFor,
} from './modes.js';

/** One Heatzy module shown as a Thermostat (plus an optional frost switch). */
export class HeatzyThermostat {
  constructor(platform, accessory, device) {
    this.platform = platform;
    this.accessory = accessory;
    this.did = device.did;
    this.name = device.name;

    const { Service, Characteristic } = platform.api.hap;
    this.Characteristic = Characteristic;

    accessory
      .getService(Service.AccessoryInformation)
      .setCharacteristic(Characteristic.Manufacturer, 'Heatzy')
      .setCharacteristic(Characteristic.Model, device.productName)
      .setCharacteristic(Characteristic.SerialNumber, device.did);

    this.thermostat =
      accessory.getService(Service.Thermostat) ??
      accessory.addService(Service.Thermostat, device.name);

    this.thermostat
      .getCharacteristic(Characteristic.CurrentHeatingCoolingState)
      .onGet(() => currentStateForMode(this.state().mode));

    this.thermostat
      .getCharacteristic(Characteristic.TargetHeatingCoolingState)
      .setProps({ validValues: [HK.OFF, HK.HEAT, HK.COOL, HK.AUTO] })
      .onGet(() => targetStateFor(this.state().mode, this.state().programmeOn))
      .onSet((value) => this.setTargetState(value));

    // No sensor on a fil-pilote module: both temperatures show the nominal
    // temperature of the current mode (19 °C Confort, 15.5 °C Eco, 7 °C frost).
    this.thermostat
      .getCharacteristic(Characteristic.CurrentTemperature)
      .setProps({ minValue: 0, maxValue: 40, minStep: 0.5 })
      .onGet(() => this.temperature());

    this.thermostat
      .getCharacteristic(Characteristic.TargetTemperature)
      .setProps({ minValue: 7, maxValue: 30, minStep: 0.5 })
      .onGet(() => Math.max(7, this.temperature()))
      .onSet(() => {
        // The radiator's own dial sets the temperature: ignore, then show the
        // nominal value again so Apple Home doesn't display a fake setting.
        setTimeout(() => this.refresh(), 1000);
      });

    this.thermostat
      .getCharacteristic(Characteristic.TemperatureDisplayUnits)
      .onGet(() => Characteristic.TemperatureDisplayUnits.CELSIUS)
      .onSet(() => {});

    const existingFrost = accessory.getServiceById(Service.Switch, 'frost');
    if (platform.frostSwitch) {
      this.frost =
        existingFrost ?? accessory.addService(Service.Switch, `${device.name} Hors-gel`, 'frost');
      this.frost
        .getCharacteristic(Characteristic.On)
        .onGet(() => this.state().mode === Mode.FROST)
        .onSet((on) => this.setFrost(on));
    } else if (existingFrost) {
      accessory.removeService(existingFrost);
    }
  }

  state() {
    if (this.platform.isStale(this.did)) {
      const { HapStatusError, HAPStatus } = this.platform.api.hap;
      throw new HapStatusError(HAPStatus.SERVICE_COMMUNICATION_FAILURE);
    }
    return this.platform.states.get(this.did);
  }

  temperature() {
    return nominalTemperature(this.state().mode, this.platform.comfortTemp);
  }

  async setTargetState(value) {
    if (value === HK.AUTO) {
      await this.send(attrsForTargetState(value), { programmeOn: true }, `target ${value}`);
      return;
    }
    await this.stopProgramme();
    const mode = { [HK.HEAT]: Mode.COMFORT, [HK.COOL]: Mode.ECO, [HK.OFF]: Mode.OFF }[value];
    await this.send(attrsForTargetState(value), { mode }, `target ${value}`);
  }

  async setFrost(on) {
    const mode = on ? Mode.FROST : Mode.ECO;
    await this.stopProgramme();
    await this.send({ mode: modeToApi(mode) }, { mode }, on ? 'frost on' : 'frost off -> eco');
  }

  /**
   * A manual mode must not be overridden by the Heatzy programme. The module
   * ignores a write mixing mode and timer_switch, so this is its own write,
   * sent only when the programme is running.
   */
  async stopProgramme() {
    if (this.platform.states.get(this.did)?.programmeOn) {
      await this.send({ timer_switch: 0 }, { programmeOn: false }, 'programme off');
    }
  }

  async send(attrs, nextState, label) {
    try {
      await this.platform.control(this.did, attrs, nextState);
      this.platform.log.info(`"${this.name}": ${label}`);
    } catch (error) {
      this.platform.log.error(`"${this.name}": cannot apply ${label}: ${error.message}`);
      const { HapStatusError, HAPStatus } = this.platform.api.hap;
      throw new HapStatusError(HAPStatus.SERVICE_COMMUNICATION_FAILURE);
    } finally {
      setTimeout(() => this.refresh(), 0);
    }
  }

  /** Pushes the cached state to Apple Home. */
  refresh() {
    if (this.platform.isStale(this.did)) {
      return;
    }
    const { mode, programmeOn } = this.platform.states.get(this.did);
    const C = this.Characteristic;
    const temp = nominalTemperature(mode, this.platform.comfortTemp);
    this.thermostat.updateCharacteristic(C.CurrentHeatingCoolingState, currentStateForMode(mode));
    this.thermostat.updateCharacteristic(
      C.TargetHeatingCoolingState,
      targetStateFor(mode, programmeOn),
    );
    this.thermostat.updateCharacteristic(C.CurrentTemperature, temp);
    this.thermostat.updateCharacteristic(C.TargetTemperature, Math.max(7, temp));
    this.frost?.updateCharacteristic(C.On, mode === Mode.FROST);
  }
}
