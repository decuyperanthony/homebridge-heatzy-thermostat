import type { HAP, PlatformAccessory } from 'homebridge';
import { CHECK_DELAY_MS, CommandCheck } from '../command-check.js';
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
  /** The end of the current chain of tasks for this module. */
  #queue: Promise<void> = Promise.resolve();

  constructor({
    hap,
    accessory,
    device,
    client,
    store,
    log,
    comfortTemperature,
    frostSwitch,
    windowSwitch,
    checkDelayMs = CHECK_DELAY_MS,
  }: {
    readonly hap: HAP;
    readonly accessory: PlatformAccessory;
    readonly device: HeatzyDevice;
    readonly client: Pick<HeatzyClient, 'send' | 'getReading'>;
    readonly store: DeviceStore;
    readonly log: Log;
    readonly comfortTemperature: number;
    readonly frostSwitch: boolean;
    readonly windowSwitch: boolean;
    readonly checkDelayMs?: number | undefined;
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

    const check = new CommandCheck({
      client,
      store,
      device,
      log,
      delayMs: checkDelayMs,
      enqueue: (task) => this.#enqueue(task),
    });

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
      forgetWindow: () => {
        this.#windowSwitch?.forget();
      },
      execute: (plan) =>
        this.#enqueue(async () => {
          // Planned here, not when the tap arrived: a previous plan may have changed the state.
          const known = store.lastKnown(device.did);
          const commands = plan({
            programmeOn: known?.programmeOn ?? true,
            mode: known?.mode ?? null,
          });
          if (commands.length === 0) {
            return; // Nothing to send: leave the module to the poller.
          }
          check.cancel();
          const label = commands.map(describeCommand).join(', then ');
          const result = await runCommands({ client, store, did: device.did, commands });
          refreshSoon();
          if (!result.ok) {
            log.error(`"${device.name}": cannot apply ${label}: ${result.error.message}`);
            throw noResponse(hap);
          }
          log.info(`"${device.name}": ${label}`);
          check.watch(commands);
        }),
    };

    this.#thermostat = new ThermostatService(context, { comfortTemperature });
    this.#frostSwitch = FrostSwitchService.sync(context, { enabled: frostSwitch });
    this.#windowSwitch = WindowSwitchService.sync(context, { enabled: windowSwitch });
  }

  /** Runs tasks one at a time. A failed one must not block the next ones. */
  #enqueue(task: () => Promise<void>): Promise<void> {
    const run = this.#queue.then(task);
    this.#queue = run.catch(() => undefined);
    return run;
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
