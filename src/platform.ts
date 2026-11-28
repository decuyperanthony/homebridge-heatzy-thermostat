import type { DynamicPlatformPlugin, PlatformAccessory } from 'homebridge';
import { markUnavailable } from './accessories/unavailable.js';
import { type ConfigError, parseConfig } from './config.js';
import type { Log, PlatformApi } from './homebridge.js';
import { HeatzyPlugin } from './plugin.js';

const reportConfigError = (log: Log, error: ConfigError): void => {
  switch (error.kind) {
    case 'not-configured':
      log.warn('Not configured yet: add your Heatzy e-mail and password in the plugin settings.');
      return;
    case 'invalid':
      log.error(
        `Invalid configuration, the plugin stays off:\n${error.issues.map((issue) => `  - ${issue}`).join('\n')}`,
      );
      return;
  }
};

/**
 * The entry point Homebridge instantiates. It validates the config and hands over to
 * HeatzyPlugin. Without a valid config it stays idle, as Homebridge verification requires, and
 * its cached accessories answer "No response".
 */
export class HeatzyPlatform implements DynamicPlatformPlugin {
  readonly #restored = new Map<string, PlatformAccessory>();

  constructor(log: Log, config: unknown, api: PlatformApi) {
    const parsed = parseConfig(config);
    if (!parsed.ok) {
      reportConfigError(log, parsed.error);
      // No network and no polling, but no stale values either.
      api.on('didFinishLaunching', () => {
        markUnavailable(api.hap, [...this.#restored.values()]);
      });
      return;
    }
    const plugin = new HeatzyPlugin({ log, api, config: parsed.value });
    api.on('didFinishLaunching', () => {
      void plugin.start([...this.#restored.values()]);
    });
    api.on('shutdown', () => {
      plugin.stop();
    });
  }

  /** Homebridge calls this for each accessory restored from its cache, before launching. */
  configureAccessory(accessory: PlatformAccessory): void {
    this.#restored.set(accessory.UUID, accessory);
  }
}
