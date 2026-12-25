import type { HAP, PlatformAccessory } from 'homebridge';
import { describeCommand, runCommands } from '../commands.js';
import type { DeviceSnapshot, DeviceStore } from '../device-store.js';
import type { HeatzyClient, HeatzyDevice } from '../heatzy/client.js';
import type { Log } from '../homebridge.js';
import { FrostSwitchService } from './frost-switch-service.js';
import { noResponse } from './hap-status.js';
import { WindowSwitchService } from './window-switch-service.js';
import { ThermostatService } from './thermostat-service.js';
import type { ServiceContext } from './types.js';

/** One Heatzy module in Apple Home: its information, a thermostat and optional frost and window switches. */
export class HeatzyAccessory {
  readonly #did: string;
  readonly #store: DeviceStore;
  readonly #thermostat: ThermostatService;
  readonly #frostSwitch: FrostSwitchService | null;
  readonly #windowSwitch: WindowSwitchService | null;
  /** The end of the current chain of plans for this module. */
  #queue: Promise<void> = Promise.resolve();

  constructor({
    hap,
    accessory,
    device,
    client,
    store,
    log,
    comfortTemperature,
    roomTemperature,
    frostSwitch,
    windowSwitch,
    persist,
  }: {
    readonly hap: HAP;
    readonly accessory: PlatformAccessory;
    readonly device: HeatzyDevice;
    readonly client: Pick<HeatzyClient, 'send'>;
    readonly store: DeviceStore;
    readonly log: Log;
    readonly comfortTemperature: number;
    /** The temperature of the room from a sensor, or null: the thermostat then shows its mode's. */
    readonly roomTemperature: () => number | null;
    readonly frostSwitch: boolean;
    readonly windowSwitch: boolean;
    /** Writes the accessory's context to disk. */
    readonly persist: () => void;
  }) {
    const { Characteristic, Service } = hap;
    this.#did = device.did;
    this.#store = store;

    (
      accessory.getService(Service.AccessoryInformation) ??
      accessory.addService(Service.AccessoryInformation)
    )
      .setCharacteristic(Characteristic.Manufacturer, 'Heatzy')
      .setCharacteristic(Characteristic.Model, device.productName)
      .setCharacteristic(Characteristic.SerialNumber, device.did);

    const refreshSoon = (delayMs = 0): void => {
      setTimeout(() => {
        this.refresh();
      }, delayMs).unref();
    };

    const context: ServiceContext = {
      hap,
      accessory,
      name: device.name,
      read: (): DeviceSnapshot => {
        const snapshot = store.read(device.did);
        if (snapshot === null) {
          throw noResponse(hap);
        }
        return snapshot;
      },
      refreshSoon,
      intended: () => store.intended(device.did),
      isOverdue: () => store.isOverdue(device.did),
      persist,
      forgetWindow: () => {
        this.#windowSwitch?.forget();
      },
      execute: (plan, { retry = false } = {}) => {
        const run = this.#queue.then(async () => {
          // Planned here, not when the tap arrived: a previous plan may have changed the state.
          const known = store.lastKnown(device.did);
          const commands = plan({
            programmeOn: known?.programmeOn ?? true,
            mode: known?.mode ?? null,
          });
          if (commands.length === 0) {
            return; // Nothing to send: leave the module to the poller.
          }
          const label = commands.map(describeCommand).join(', then ');
          const result = await runCommands({ client, store, did: device.did, commands });
          refreshSoon();
          const name = store.nameOf(device.did) ?? device.name;
          if (!result.ok) {
            const message = `"${name}": cannot apply ${label}: ${result.error.message}`;
            if (retry) {
              log.debug(message);
            } else {
              log.error(message);
            }
            throw noResponse(hap);
          }
          log.info(`"${name}": ${label}${retry ? ' (sent again for the window)' : ''}`);
        });
        this.#queue = run.catch(() => undefined); // a failed plan must not block the next ones
        return run;
      },
    };

    this.#thermostat = new ThermostatService(context, { comfortTemperature, roomTemperature });
    this.#frostSwitch = FrostSwitchService.sync(context, { enabled: frostSwitch });
    this.#windowSwitch = WindowSwitchService.sync(context, { enabled: windowSwitch });
  }

  /** After a reading: the cloud answers, so finish what the window switch could not do before. */
  async onReading(): Promise<void> {
    this.refresh();
    await this.#windowSwitch?.followUp();
  }

  /** The window's own sensor says it is shut, whatever Apple Home told us. */
  async onWindowShut(): Promise<void> {
    await this.#windowSwitch?.onWindowShut();
  }

  /** Pushes the stored state to Apple Home, unless it is too old to trust. */
  refresh(): void {
    const snapshot = this.#store.read(this.#did);
    if (snapshot !== null) {
      this.#thermostat.refresh(snapshot);
      this.#frostSwitch?.refresh(snapshot);
    }
    this.#windowSwitch?.refresh();
  }
}
