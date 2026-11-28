import { HeatzyClient } from './heatzy-api.js';
import { HeatzyThermostat } from './accessory.js';
import { modeFromApi } from './modes.js';

export const PLATFORM_NAME = 'HeatzyThermostat';
export const PLUGIN_NAME = 'homebridge-heatzy-thermostat';

const MIN_POLL_SECONDS = 30;
const MAX_BACKOFF_MS = 10 * 60 * 1000;
const USER_ACTION_GRACE_MS = 15_000;
const DISCOVERY_INTERVAL_MS = 6 * 3600 * 1000;

export class HeatzyPlatform {
  constructor(log, config, api) {
    this.log = log;
    this.api = api;
    this.config = config ?? {};
    this.cached = new Map(); // UUID -> PlatformAccessory restored from cache
    this.handlers = new Map(); // did -> HeatzyThermostat
    this.states = new Map(); // did -> { mode, programmeOn, lastOkAt, lastActionAt }
    this.pollTimer = null;
    this.discoveryTimer = null;
    this.failures = 0;
    this.stopped = false;

    if (!this.config.username || !this.config.password) {
      this.log.error(
        'Missing Heatzy username or password: open the plugin settings. The plugin is disabled.',
      );
      return;
    }

    this.pollMs = Math.max(MIN_POLL_SECONDS, Number(this.config.pollInterval) || 60) * 1000;
    this.comfortTemp = Number(this.config.comfortTemperature) || 19;
    this.frostSwitch = this.config.frostSwitch === true;
    this.exclude = new Set((this.config.exclude ?? []).map((s) => String(s).toLowerCase()));

    this.client = new HeatzyClient({
      username: this.config.username,
      password: this.config.password,
      baseUrl: this.config.apiBaseUrl || undefined,
    });

    api.on('didFinishLaunching', () => this.start());
    api.on('shutdown', () => this.stop());
  }

  /** Homebridge calls this for each accessory restored from its cache. */
  configureAccessory(accessory) {
    this.cached.set(accessory.UUID, accessory);
  }

  async start() {
    await this.discover();
    this.discoveryTimer = setInterval(() => this.discover(), DISCOVERY_INTERVAL_MS);
    await this.pollAll();
  }

  stop() {
    this.stopped = true;
    clearTimeout(this.pollTimer);
    clearInterval(this.discoveryTimer);
  }

  async discover() {
    let devices;
    try {
      devices = await this.client.listDevices();
    } catch (error) {
      this.log.error(`Cannot list Heatzy modules: ${error.message}. Retrying in 5 minutes.`);
      if (!this.stopped) {
        setTimeout(() => this.discover(), 5 * 60 * 1000);
      }
      return;
    }

    const kept = devices.filter(
      (d) => !this.exclude.has(d.did.toLowerCase()) && !this.exclude.has(d.name.toLowerCase()),
    );
    const seen = new Set();

    for (const device of kept) {
      const uuid = this.api.hap.uuid.generate(`heatzy-thermostat:${device.did}`);
      seen.add(uuid);
      if (this.handlers.has(device.did)) {
        continue;
      }
      let accessory = this.cached.get(uuid);
      if (!accessory) {
        accessory = new this.api.platformAccessory(device.name, uuid);
        this.api.registerPlatformAccessories(PLUGIN_NAME, PLATFORM_NAME, [accessory]);
        this.cached.set(uuid, accessory);
        this.log.info(`Added "${device.name}" (${device.productName})`);
      }
      accessory.context.device = device;
      this.states.set(
        device.did,
        this.states.get(device.did) ?? {
          mode: null,
          programmeOn: false,
          lastOkAt: 0,
          lastActionAt: 0,
        },
      );
      this.handlers.set(device.did, new HeatzyThermostat(this, accessory, device));
    }

    const stale = [...this.cached.values()].filter((a) => !seen.has(a.UUID));
    if (stale.length > 0) {
      for (const accessory of stale) {
        this.log.info(`Removed "${accessory.displayName}" (no longer on the Heatzy account)`);
        this.cached.delete(accessory.UUID);
        const did = accessory.context?.device?.did;
        if (did) {
          this.handlers.delete(did);
          this.states.delete(did);
        }
      }
      this.api.unregisterPlatformAccessories(PLUGIN_NAME, PLATFORM_NAME, stale);
    }
    this.log.info(`Heatzy modules: ${kept.map((d) => d.name).join(', ') || 'none'}`);
  }

  async pollAll() {
    if (this.stopped) {
      return;
    }
    let anyOk = false;
    let anyFailed = false;
    for (const did of this.handlers.keys()) {
      const state = this.states.get(did);
      if (Date.now() - state.lastActionAt < USER_ACTION_GRACE_MS) {
        anyOk = true; // Don't overwrite a change the user just made.
        continue;
      }
      try {
        const latest = await this.client.getState(did);
        const mode = modeFromApi(latest.rawMode);
        if (mode === null) {
          this.log.warn(
            `Unknown mode "${latest.rawMode}" for ${did}: is it a Heatzy Pilote V1? Only V2 and later are supported.`,
          );
        }
        // Ignore an answer that arrived after a user action started.
        if (Date.now() - state.lastActionAt >= USER_ACTION_GRACE_MS) {
          state.mode = mode;
          state.programmeOn = latest.programmeOn;
        }
        state.lastOkAt = Date.now();
        anyOk = true;
        this.handlers.get(did)?.refresh();
      } catch (error) {
        anyFailed = true;
        this.log.warn(
          `Heatzy poll failed for "${this.handlers.get(did)?.name ?? did}": ${error.message}`,
        );
      }
    }

    // Exponential backoff when the cloud is down, back to normal once it answers.
    this.failures = anyFailed && !anyOk ? this.failures + 1 : 0;
    const delay = Math.min(this.pollMs * 2 ** this.failures, Math.max(MAX_BACKOFF_MS, this.pollMs));
    this.pollTimer = setTimeout(() => this.pollAll(), delay);
  }

  /** True when the last successful read is too old: Apple Home then shows "No response". */
  isStale(did) {
    const state = this.states.get(did);
    return !state || Date.now() - state.lastOkAt > Math.max(5 * this.pollMs, 5 * 60 * 1000);
  }

  async control(did, attrs, nextState) {
    const state = this.states.get(did);
    state.lastActionAt = Date.now();
    await this.client.control(did, attrs);
    Object.assign(state, nextState, { lastOkAt: Date.now(), lastActionAt: Date.now() });
  }
}
