import { z } from 'zod';
import { describeError } from '../describe-error.js';
import type { Command } from '../domain/homekit.js';
import type { PilotMode } from '../domain/pilot-mode.js';
import { err, ok, type Result } from '../result.js';
import { HeatzyError, isAuthFailure } from './errors.js';
import { bindingsResponse, errorResponse, latestResponse, loginResponse } from './schemas.js';
import { pilotModeFromWire, pilotModeToWire } from './wire.js';

export const DEFAULT_BASE_URL = 'https://euapi.gizwits.com';
/** Public application id of the Heatzy app, the same in every Heatzy integration. */
const APPLICATION_ID = 'c70a66ff039d41b4a220e198b0fcc8b3';
const TOKEN_REFRESH_MARGIN_MS = 5 * 60_000;
const DEFAULT_TOKEN_LIFETIME_MS = 24 * 3_600_000;
const DEFAULT_TIMEOUT_MS = 10_000;
/**
 * HomeKit gives a write 10 s in all before it reports a timeout and blames the plugin. A plan
 * has at most two writes, so each one gets 4 s.
 */
const DEFAULT_WRITE_TIMEOUT_MS = 4_000;
const PAGE_SIZE = 100;
/** 5,000 modules: far beyond any home, and a stop if the cloud ever ignores `skip`. */
const MAX_PAGES = 50;
/** After a wrong password, wait this long before trying again instead of at every poll. */
const LOGIN_REJECTED_PAUSE_MS = 15 * 60_000;

export type HeatzyDevice = {
  readonly did: string;
  readonly name: string;
  readonly productName: string;
};

export type DeviceReading = {
  readonly mode: PilotMode | null;
  /** As answered by the module, to name an unknown mode in the logs. */
  readonly rawMode: string | number | null;
  readonly programmeOn: boolean;
};

export type HeatzyClientOptions = {
  readonly username: string;
  readonly password: string;
  readonly baseUrl?: string | undefined;
  readonly fetch?: typeof fetch;
  readonly now?: () => number;
  /** Timeout of reads and logins. */
  readonly timeoutMs?: number;
  /** Timeout of each write, shorter so a whole plan fits in HomeKit's 10 s. */
  readonly writeTimeoutMs?: number;
};

type Method = 'GET' | 'POST';

type RequestOptions<S extends z.ZodType> = {
  readonly method: Method;
  readonly path: string;
  readonly schema: S;
  readonly body?: unknown;
  readonly authenticated?: boolean;
  readonly isRetry?: boolean;
  readonly timeoutMs?: number;
};

type Session = { readonly token: string; readonly expiresAt: number };

type HttpReply = { readonly status: number; readonly json: unknown };

const parseJson = (text: string): unknown => {
  if (text === '') {
    return null;
  }
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
};

const firstNonEmpty = (...values: readonly (string | null | undefined)[]): string | undefined =>
  values.find((value) => value !== null && value !== undefined && value !== '') ?? undefined;

const httpError = ({
  method,
  path,
  reply,
}: {
  readonly method: Method;
  readonly path: string;
  readonly reply: HttpReply;
}): HeatzyError => {
  const body = errorResponse.safeParse(reply.json);
  const code = body.success ? (body.data.error_code ?? null) : null;
  const detail = body.success && body.data.error_message ? ` (${body.data.error_message})` : '';
  return new HeatzyError({
    kind: isAuthFailure({ status: reply.status, code }) ? 'auth' : 'http',
    message: `Heatzy API ${method} ${path} failed: HTTP ${String(reply.status)}${detail}`,
    status: reply.status,
    code,
  });
};

/**
 * Client for the Heatzy cloud (Gizwits), on Node's built-in fetch. Every method returns a
 * Result: a network outage or an expired session is an expected failure, never an exception.
 */
export class HeatzyClient {
  // Private fields: the credentials never show up in util.inspect() or a logged object.
  readonly #username: string;
  readonly #password: string;
  readonly #baseUrl: string;
  readonly #fetch: typeof fetch;
  readonly #now: () => number;
  readonly #timeoutMs: number;
  readonly #writeTimeoutMs: number;
  #session: Session | null = null;
  #pendingLogin: Promise<Result<Session, HeatzyError>> | null = null;
  #rejectedLogin: { readonly error: HeatzyError; readonly until: number } | null = null;

  constructor(options: HeatzyClientOptions) {
    this.#username = options.username;
    this.#password = options.password;
    this.#baseUrl = (options.baseUrl ?? DEFAULT_BASE_URL).replace(/\/+$/, '');
    this.#fetch = options.fetch ?? globalThis.fetch;
    this.#now = options.now ?? Date.now;
    this.#timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
    this.#writeTimeoutMs = options.writeTimeoutMs ?? DEFAULT_WRITE_TIMEOUT_MS;
  }

  /** Every module bound to the account. */
  async listDevices(): Promise<Result<readonly HeatzyDevice[], HeatzyError>> {
    let devices: readonly HeatzyDevice[] = [];
    for (let skip = 0; skip < MAX_PAGES * PAGE_SIZE; skip += PAGE_SIZE) {
      const page = await this.#request({
        method: 'GET',
        path: `/app/bindings?limit=${String(PAGE_SIZE)}&skip=${String(skip)}`,
        schema: bindingsResponse,
      });
      if (!page.ok) {
        return page;
      }
      devices = [
        ...devices,
        ...page.value.devices.map((device) => ({
          did: device.did,
          name: firstNonEmpty(device.dev_alias, device.product_name) ?? device.did,
          productName: firstNonEmpty(device.product_name) ?? 'Heatzy',
        })),
      ];
      if (page.value.devices.length < PAGE_SIZE) {
        return ok(devices);
      }
    }
    return err(
      new HeatzyError({
        kind: 'invalid-response',
        message: `Heatzy API kept sending modules after ${String(MAX_PAGES)} pages`,
      }),
    );
  }

  /** The latest state a module reported to the cloud. */
  async getReading(did: string): Promise<Result<DeviceReading, HeatzyError>> {
    const latest = await this.#request({
      method: 'GET',
      path: `/app/devdata/${encodeURIComponent(did)}/latest`,
      schema: latestResponse,
    });
    if (!latest.ok) {
      return latest;
    }
    const { mode, timer_switch: timerSwitch } = latest.value.attr;
    return ok({
      mode: pilotModeFromWire(mode),
      rawMode: mode ?? null,
      programmeOn: timerSwitch === 1 || timerSwitch === true,
    });
  }

  /**
   * Sends one command, as one write with one attribute. Checked on real Pilote_Soc modules:
   * a write mixing `mode` with `timer_switch` is answered 200, then silently ignored.
   */
  async send({
    did,
    command,
  }: {
    readonly did: string;
    readonly command: Command;
  }): Promise<Result<void, HeatzyError>> {
    const attrs =
      command.kind === 'set-mode'
        ? { mode: pilotModeToWire(command.mode) }
        : { timer_switch: command.on ? 1 : 0 };
    const result = await this.#request({
      method: 'POST',
      path: `/app/control/${encodeURIComponent(did)}`,
      schema: z.unknown(),
      body: { attrs },
      timeoutMs: this.#writeTimeoutMs,
    });
    return result.ok ? ok(undefined) : result;
  }

  async #request<S extends z.ZodType>(
    options: RequestOptions<S>,
  ): Promise<Result<z.output<S>, HeatzyError>> {
    const {
      method,
      path,
      schema,
      body,
      authenticated = true,
      isRetry = false,
      timeoutMs = this.#timeoutMs,
    } = options;

    let token: string | null = null;
    if (authenticated) {
      const session = await this.#currentSession();
      if (!session.ok) {
        return session;
      }
      token = session.value.token;
    }

    const reply = await this.#fetchJson({
      method,
      path,
      body,
      timeoutMs,
      headers: {
        Accept: 'application/json',
        'X-Gizwits-Application-Id': APPLICATION_ID,
        ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
        ...(token === null ? {} : { 'X-Gizwits-User-token': token }),
      },
    });
    if (!reply.ok) {
      return reply;
    }

    if (reply.value.status >= 400) {
      const error = httpError({ method, path, reply: reply.value });
      if (authenticated && !isRetry && error.kind === 'auth') {
        // The token expired early or was revoked: log in again once.
        this.#session = null;
        return this.#request({ ...options, isRetry: true });
      }
      return err(error);
    }

    const parsed = schema.safeParse(reply.value.json);
    return parsed.success
      ? ok(parsed.data)
      : err(
          new HeatzyError({
            kind: 'invalid-response',
            message: `Heatzy API ${method} ${path} answered an unexpected body`,
            cause: parsed.error,
          }),
        );
  }

  async #fetchJson({
    method,
    path,
    headers,
    body,
    timeoutMs,
  }: {
    readonly method: Method;
    readonly path: string;
    readonly headers: Record<string, string>;
    readonly body: unknown;
    readonly timeoutMs: number;
  }): Promise<Result<HttpReply, HeatzyError>> {
    try {
      const response = await this.#fetch(`${this.#baseUrl}${path}`, {
        method,
        headers,
        body: body === undefined ? null : JSON.stringify(body),
        signal: AbortSignal.timeout(timeoutMs),
      });
      return ok({ status: response.status, json: parseJson(await response.text()) });
    } catch (error) {
      // Network down, DNS failure or timeout.
      return err(
        new HeatzyError({
          kind: 'network',
          message: `Heatzy cloud unreachable (${describeError(error)})`,
          cause: error,
        }),
      );
    }
  }

  async #currentSession(): Promise<Result<Session, HeatzyError>> {
    if (this.#session && this.#session.expiresAt - TOKEN_REFRESH_MARGIN_MS > this.#now()) {
      return ok(this.#session);
    }
    if (this.#rejectedLogin && this.#rejectedLogin.until > this.#now()) {
      return err(this.#rejectedLogin.error);
    }
    // Several accessories may ask at once: they share a single login call.
    this.#pendingLogin ??= this.#logIn().finally(() => {
      this.#pendingLogin = null;
    });
    return this.#pendingLogin;
  }

  async #logIn(): Promise<Result<Session, HeatzyError>> {
    const result = await this.#request({
      method: 'POST',
      path: '/app/login',
      schema: loginResponse,
      body: { username: this.#username, password: this.#password, lang: 'en' },
      authenticated: false,
    });
    if (!result.ok) {
      if (result.error.kind === 'auth') {
        // Wrong credentials stay wrong: do not hammer the cloud with a login per module and poll.
        this.#rejectedLogin = { error: result.error, until: this.#now() + LOGIN_REJECTED_PAUSE_MS };
      }
      return result;
    }
    this.#rejectedLogin = null;
    const { token, expire_at: expireAt } = result.value;
    this.#session = {
      token,
      expiresAt: expireAt === undefined ? this.#now() + DEFAULT_TOKEN_LIFETIME_MS : expireAt * 1000,
    };
    return ok(this.#session);
  }
}
