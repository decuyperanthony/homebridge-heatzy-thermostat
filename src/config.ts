import { z } from 'zod';
import { err, ok, type Result } from './result.js';

const required = { error: 'is required' };

const LOOPBACK_HOSTS: ReadonlySet<string> = new Set(['localhost', '127.0.0.1', '[::1]']);

/** The credentials go to this URL: never in clear text over the network. */
const isSafeBaseUrl = (value: string): boolean => {
  const url = new URL(value);
  return (
    url.protocol === 'https:' || (url.protocol === 'http:' && LOOPBACK_HOSTS.has(url.hostname))
  );
};

/** Blank entries (an empty row left in the settings screen) are ignored, not an error. */
const lowerCaseSet = (entries: readonly string[]): ReadonlySet<string> =>
  new Set(entries.map((entry) => entry.trim().toLowerCase()).filter((entry) => entry !== ''));

const LOOPBACK_WS_HOSTS: ReadonlySet<string> = new Set(['localhost', '127.0.0.1', '[::1]']);

/** The matter-server is on the same machine as Homebridge: never reach for another one over the network. */
const isLocalWebSocketUrl = (value: string): boolean => {
  const url = new URL(value);
  return url.protocol === 'ws:' && LOOPBACK_WS_HOSTS.has(url.hostname);
};

const configSchema = z
  .object({
    username: z.string(required).trim().min(1, required),
    password: z.string(required).min(1, required),
    /** Seconds between two reads of every module. */
    pollInterval: z.number().int().min(30).max(3600).default(60),
    /** The Confort temperature set on the radiators' own dial. Display only. */
    comfortTemperature: z.number().min(10).max(28).default(19),
    /** Another Confort temperature for some modules, by name or did. Display only, like the global one. */
    comfortOverrides: z
      .array(
        z.object({
          module: z.string(required).trim().min(1, required),
          temperature: z.number().min(10).max(28),
        }),
      )
      .default([]),
    frostSwitch: z.boolean().default(false),
    windowSwitch: z.boolean().default(false),
    /** Module names or dids to hide, case-insensitive. */
    exclude: z.array(z.string()).default([]),
    /** Optional: a Matter temperature sensor per module, shown instead of the temperature of its mode. */
    roomSensors: z
      .array(
        z.object({
          module: z.string(required).trim().min(1, required),
          nodeId: z.number().int().min(1),
          endpoint: z.number().int().min(0).default(1),
        }),
      )
      .default([]),
    /** Optional: the Matter contact sensor of the window next to a module, a safety net for `windowSwitch`. */
    windowSensors: z
      .array(
        z.object({
          module: z.string(required).trim().min(1, required),
          nodeId: z.number().int().min(1),
          endpoint: z.number().int().min(0).default(1),
        }),
      )
      .default([]),
    matterServerUrl: z
      .url()
      .refine(isLocalWebSocketUrl, 'must be ws:// on localhost')
      .default('ws://127.0.0.1:5580/ws'),
    /** Not in the settings UI: lets the tests point the plugin at a fake Heatzy cloud. */
    apiBaseUrl: z
      .url()
      .refine(isSafeBaseUrl, 'must use https, or http on localhost only')
      .optional(),
  })
  .transform((config) => ({
    username: config.username,
    password: config.password,
    pollIntervalMs: config.pollInterval * 1000,
    comfortTemperature: config.comfortTemperature,
    comfortOverrides: config.comfortOverrides.map((override) => ({
      module: override.module.toLowerCase(),
      temperature: override.temperature,
    })),
    frostSwitch: config.frostSwitch,
    windowSwitch: config.windowSwitch,
    excluded: lowerCaseSet(config.exclude),
    roomSensors: config.roomSensors.map((sensor) => ({
      module: sensor.module.toLowerCase(),
      nodeId: sensor.nodeId,
      endpoint: sensor.endpoint,
    })),
    windowSensors: config.windowSensors.map((sensor) => ({
      module: sensor.module.toLowerCase(),
      nodeId: sensor.nodeId,
      endpoint: sensor.endpoint,
    })),
    matterServerUrl: config.matterServerUrl,
    apiBaseUrl: config.apiBaseUrl,
  }));

export type PluginConfig = z.output<typeof configSchema>;

export type ConfigError =
  | { readonly kind: 'not-configured' }
  | { readonly kind: 'invalid'; readonly issues: readonly string[] };

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null;

/**
 * Validates the platform block of config.json. A block without credentials is "not configured":
 * Homebridge verification requires the plugin to stay idle until the user sets it up.
 */
export const parseConfig = (raw: unknown): Result<PluginConfig, ConfigError> => {
  if (!isRecord(raw) || (raw['username'] === undefined && raw['password'] === undefined)) {
    return err({ kind: 'not-configured' });
  }
  const parsed = configSchema.safeParse(raw);
  if (!parsed.success) {
    // Zod messages never contain the input, so the password cannot leak into the logs.
    const issues = parsed.error.issues.map(
      (issue) => `${issue.path.map(String).join('.') || 'config'}: ${issue.message}`,
    );
    return err({ kind: 'invalid', issues });
  }
  return ok(parsed.data);
};
