import type { PlatformAccessory } from 'homebridge';
import { z } from 'zod';
import { HeatzyAccessory } from './accessories/heatzy-accessory.js';
import type { PluginConfig } from './config.js';
import { describeError } from './describe-error.js';
import { DeviceStore } from './device-store.js';
import { HeatzyClient, type HeatzyDevice } from './heatzy/client.js';
import type { Log, PluginApi } from './homebridge.js';
import { Poller } from './poller.js';
import {
  matterServerReader,
  RoomTemperaturePoller,
  RoomTemperatures,
  type ReadAttribute,
  type RoomSensorTarget,
} from './room-temperature.js';
import { PLATFORM_NAME, PLUGIN_NAME } from './settings.js';

/** Modules added or removed in the Heatzy app show up within this delay. */
const DISCOVERY_INTERVAL_MS = 6 * 3_600_000;
const DISCOVERY_RETRY_MS = 5 * 60_000;
/** A state older than this, or 5 poll intervals, shows "No response" rather than a guess. */
const MIN_STALE_MS = 5 * 60_000;

/** A sensor not heard of for this long is forgotten: the radiator shows its mode's temperature again. */
const ROOM_TEMPERATURE_STALE_MS = 15 * 60_000;
const ROOM_TEMPERATURE_INTERVAL_MS = 60_000;

type Client = Pick<HeatzyClient, 'listDevices' | 'getReading' | 'send'>;

/**
 * The cache key of a module. Never change it: Apple Home keeps rooms, names and scenes per
 * accessory, and a new UUID would make every radiator a new, unconfigured accessory.
 */
export const accessoryUuidSeed = (did: string): string => `heatzy-thermostat:${did}`;

/** The module saved in each accessory's context. The cache is a file on disk: validate it. */
const cachedDeviceSchema = z.object({
  did: z.string().min(1),
  name: z.string().min(1),
  productName: z.string().min(1),
});

const DEVICE_CONTEXT_KEY = 'device';

const cachedDevice = (accessory: PlatformAccessory): HeatzyDevice | null => {
  const parsed = cachedDeviceSchema.safeParse(accessory.context[DEVICE_CONTEXT_KEY]);
  return parsed.success ? parsed.data : null;
};

/** The plugin once configured: discovers the modules, keeps them in sync and handles commands. */
export class HeatzyPlugin {
  readonly #log: Log;
  readonly #api: PluginApi;
  readonly #config: PluginConfig;
  readonly #client: Client;
  readonly #store: DeviceStore;
  readonly #poller: Poller;
  readonly #roomTemperatures = new RoomTemperatures({ staleAfterMs: ROOM_TEMPERATURE_STALE_MS });
  readonly #roomPoller: RoomTemperaturePoller | undefined;
  /** UUID → accessory, restored from the Homebridge cache or created here. */
  readonly #accessories = new Map<string, PlatformAccessory>();
  /** did → handler of a module currently on the account. */
  readonly #handlers = new Map<string, HeatzyAccessory>();
  #discoveryTimer: NodeJS.Timeout | undefined;
  #retryTimer: NodeJS.Timeout | undefined;
  #stopped = false;

  constructor({
    log,
    api,
    config,
    client,
    readAttribute,
  }: {
    readonly log: Log;
    readonly api: PluginApi;
    readonly config: PluginConfig;
    readonly client?: Client;
    readonly readAttribute?: ReadAttribute;
  }) {
    this.#log = log;
    this.#api = api;
    this.#config = config;
    this.#client =
      client ??
      new HeatzyClient({
        username: config.username,
        password: config.password,
        baseUrl: config.apiBaseUrl,
      });
    this.#store = new DeviceStore({
      staleAfterMs: Math.max(5 * config.pollIntervalMs, MIN_STALE_MS),
    });
    this.#poller = new Poller({
      client: this.#client,
      store: this.#store,
      intervalMs: config.pollIntervalMs,
      log,
      onUpdate: (did) => this.#handlers.get(did)?.refresh(),
    });
    if (config.roomSensors.length > 0) {
      this.#roomPoller = new RoomTemperaturePoller({
        read: readAttribute ?? matterServerReader(config.matterServerUrl),
        temperatures: this.#roomTemperatures,
        targets: () => this.#roomSensorTargets(),
        intervalMs: ROOM_TEMPERATURE_INTERVAL_MS,
        log,
        onUpdate: (did) => this.#handlers.get(did)?.refresh(),
      });
    }
  }

  /**
   * Starts once Homebridge has restored its cached accessories. Cached modules get their
   * handlers before discovery, so a cloud outage at startup shows "No response" rather than
   * stale values, and polling still runs. Never rejects.
   */
  async start(restored: readonly PlatformAccessory[]): Promise<void> {
    try {
      this.#restore(restored);
      await this.discover();
      if (this.#stopped) {
        return; // Homebridge shut down during the first discovery.
      }
      this.#discoveryTimer = setInterval(() => void this.#discoverSafely(), DISCOVERY_INTERVAL_MS);
      this.#discoveryTimer.unref();
      this.#roomPoller?.start();
      await this.#poller.start();
    } catch (error) {
      this.#log.error(`Unexpected error while starting: ${describeError(error)}`);
    }
  }

  stop(): void {
    this.#stopped = true;
    this.#poller.stop();
    this.#roomPoller?.stop();
    clearInterval(this.#discoveryTimer);
    clearTimeout(this.#retryTimer);
  }

  /** Matches the accessories with the modules of the account: adds, keeps and removes. */
  async discover(): Promise<void> {
    const result = await this.#client.listDevices();
    if (!result.ok) {
      this.#log.error(
        `Cannot list the Heatzy modules: ${result.error.message}. Retrying in 5 minutes.`,
      );
      this.#scheduleRetry();
      return;
    }

    const devices = result.value.filter((device) => !this.#isExcluded(device));
    const wanted = new Map(
      devices.map((device) => [this.#api.hap.uuid.generate(accessoryUuidSeed(device.did)), device]),
    );

    for (const [uuid, device] of wanted) {
      this.#store.track(device);
      if (!this.#handlers.has(device.did)) {
        this.#handlers.set(device.did, this.#attach(uuid, device));
      }
    }

    const kept = new Set(devices.map((device) => device.did));
    for (const did of this.#handlers.keys()) {
      if (!kept.has(did)) {
        this.#handlers.delete(did);
        this.#store.forget(did);
      }
    }

    const stale = [...this.#accessories.values()].filter(
      (accessory) => !wanted.has(accessory.UUID),
    );
    if (stale.length > 0) {
      for (const accessory of stale) {
        this.#accessories.delete(accessory.UUID);
        this.#log.info(
          `Removed "${accessory.displayName}" (excluded, or no longer on the account)`,
        );
      }
      this.#api.unregisterPlatformAccessories(PLUGIN_NAME, PLATFORM_NAME, stale);
    }

    this.#log.info(`Heatzy modules: ${devices.map((device) => device.name).join(', ') || 'none'}`);
  }

  #restore(restored: readonly PlatformAccessory[]): void {
    for (const accessory of restored) {
      this.#accessories.set(accessory.UUID, accessory);
      const device = cachedDevice(accessory);
      if (device && !this.#isExcluded(device)) {
        this.#store.track(device);
        this.#handlers.set(device.did, this.#attach(accessory.UUID, device));
      }
    }
  }

  /**
   * discover() for timers: an unexpected exception is logged, never left as an unhandled
   * rejection, which would make Homebridge shut down the whole bridge.
   */
  async #discoverSafely(): Promise<void> {
    if (this.#stopped) {
      return;
    }
    try {
      await this.discover();
    } catch (error) {
      this.#log.error(`Unexpected error while listing the Heatzy modules: ${describeError(error)}`);
    }
  }

  #attach(uuid: string, device: HeatzyDevice): HeatzyAccessory {
    const cached = this.#accessories.get(uuid);
    const accessory = cached ?? new this.#api.platformAccessory(device.name, uuid);
    accessory.context[DEVICE_CONTEXT_KEY] = device;
    const handler = new HeatzyAccessory({
      hap: this.#api.hap,
      accessory,
      device,
      client: this.#client,
      store: this.#store,
      log: this.#log,
      comfortTemperature: this.#comfortTemperatureOf(device),
      roomTemperature: () => this.#roomTemperatures.read(device.did),
      frostSwitch: this.#config.frostSwitch,
      windowSwitch: this.#config.windowSwitch,
    });
    if (!cached) {
      // Registered after its services exist, so Apple Home sees a complete accessory.
      this.#api.registerPlatformAccessories(PLUGIN_NAME, PLATFORM_NAME, [accessory]);
      this.#accessories.set(uuid, accessory);
      this.#log.info(`Added "${device.name}" (${device.productName})`);
    }
    return handler;
  }

  /** The sensors of the configured modules that are on the account, found by name or did. */
  #roomSensorTargets(): readonly RoomSensorTarget[] {
    return this.#store
      .devices()
      .flatMap((device) =>
        this.#config.roomSensors
          .filter(
            ({ module }) =>
              module === device.did.toLowerCase() || module === device.name.toLowerCase(),
          )
          .map(({ nodeId, endpoint }) => ({ did: device.did, nodeId, endpoint })),
      );
  }

  /** The Confort temperature set on this radiator's dial: its own, or the global one. */
  #comfortTemperatureOf({ did, name }: HeatzyDevice): number {
    const override = this.#config.comfortOverrides.find(
      ({ module }) => module === did.toLowerCase() || module === name.toLowerCase(),
    );
    return override?.temperature ?? this.#config.comfortTemperature;
  }

  #isExcluded({ did, name }: HeatzyDevice): boolean {
    const { excluded } = this.#config;
    return excluded.has(did.toLowerCase()) || excluded.has(name.toLowerCase());
  }

  #scheduleRetry(): void {
    if (this.#stopped || this.#retryTimer !== undefined) {
      return;
    }
    this.#retryTimer = setTimeout(() => {
      this.#retryTimer = undefined;
      void this.#discoverSafely();
    }, DISCOVERY_RETRY_MS);
    this.#retryTimer.unref();
  }
}
