// A minimal Homebridge API around the real HAP-NodeJS and the real PlatformAccessory class.
import { EventEmitter } from 'node:events';
import * as hap from '@homebridge/hap-nodejs';
import type { PlatformAccessory } from 'homebridge';
import type { PlatformApi } from '../src/homebridge.js';

type PlatformAccessoryClass = PlatformApi['platformAccessory'];

/** Checks what can be checked at runtime: the class name and the methods the plugin calls. */
const isPlatformAccessoryClass = (value: unknown): value is PlatformAccessoryClass => {
  if (typeof value !== 'function' || value.name !== 'PlatformAccessory') {
    return false;
  }
  const prototype: unknown = value.prototype;
  return (
    typeof prototype === 'object' &&
    prototype !== null &&
    ['getService', 'addService', 'getServiceById', 'removeService'].every((method) =>
      Reflect.has(prototype, method),
    )
  );
};

/** Homebridge exports only the PlatformAccessory type: load the class from its own file. */
const loadPlatformAccessory = async (): Promise<PlatformAccessoryClass> => {
  const url = new URL('../node_modules/homebridge/dist/platformAccessory.js', import.meta.url);
  const module: unknown = await import(url.href);
  if (
    typeof module === 'object' &&
    module !== null &&
    'PlatformAccessory' in module &&
    isPlatformAccessoryClass(module.PlatformAccessory)
  ) {
    return module.PlatformAccessory;
  }
  throw new Error('PlatformAccessory not found in the homebridge package');
};

export type FakeHomebridge = {
  readonly api: PlatformApi;
  readonly registered: () => readonly PlatformAccessory[];
  /** How many times an accessory was written to disk. */
  readonly saves: () => number;
  readonly emit: (event: 'didFinishLaunching' | 'shutdown') => void;
  readonly listenerCount: () => number;
};

export const fakeHomebridge = async (): Promise<FakeHomebridge> => {
  const events = new EventEmitter();
  let registered: readonly PlatformAccessory[] = [];
  let saves = 0;
  const api: PlatformApi = {
    hap,
    platformAccessory: await loadPlatformAccessory(),
    registerPlatformAccessories: (_plugin, _platform, accessories) => {
      registered = [...registered, ...accessories];
    },
    updatePlatformAccessories: (accessories) => {
      saves += accessories.length;
    },
    unregisterPlatformAccessories: (_plugin, _platform, accessories) => {
      registered = registered.filter((accessory) => !accessories.includes(accessory));
    },
    on: (event, listener) => {
      events.on(event, listener);
      return api;
    },
  };
  return {
    api,
    registered: () => registered,
    saves: () => saves,
    emit: (event) => {
      events.emit(event);
    },
    listenerCount: () => events.eventNames().length,
  };
};

export const required = <T>(value: T | null | undefined, what: string): T => {
  if (value === null || value === undefined) {
    throw new Error(`Missing ${what}`);
  }
  return value;
};
