// Minimal client for the Heatzy cloud (Gizwits). Uses Node's built-in fetch,
// so the plugin has no runtime dependency.

export const DEFAULT_BASE_URL = 'https://euapi.gizwits.com';
// Public application id of the Heatzy app, used by every Heatzy integration.
export const APPLICATION_ID = 'c70a66ff039d41b4a220e198b0fcc8b3';

const TOKEN_REFRESH_MARGIN_MS = 5 * 60 * 1000;
const REQUEST_TIMEOUT_MS = 10_000;

export class HeatzyError extends Error {
  constructor(message, { status = null, code = null } = {}) {
    super(message);
    this.name = 'HeatzyError';
    this.status = status;
    this.code = code;
  }

  get isAuthError() {
    // 9004: token invalid, 9005/9015: user/password wrong (Gizwits codes).
    return this.status === 401 || this.status === 403 || [9004, 9005, 9015].includes(this.code);
  }
}

export class HeatzyClient {
  constructor({
    username,
    password,
    baseUrl = DEFAULT_BASE_URL,
    fetchImpl = globalThis.fetch,
    now = Date.now,
  }) {
    if (!username || !password) {
      throw new Error('Heatzy username and password are required');
    }
    this.username = username;
    this.password = password;
    this.baseUrl = baseUrl.replace(/\/+$/, '');
    this.fetch = fetchImpl;
    this.now = now;
    this.token = null;
    this.tokenExpiresAt = 0;
    this.loginPromise = null;
  }

  async request(method, path, { body, auth = true, retryOnAuthError = true } = {}) {
    const headers = {
      Accept: 'application/json',
      'X-Gizwits-Application-Id': APPLICATION_ID,
    };
    if (body !== undefined) {
      headers['Content-Type'] = 'application/json';
    }
    if (auth) {
      headers['X-Gizwits-User-token'] = await this.getToken();
    }

    let response;
    try {
      response = await this.fetch(`${this.baseUrl}${path}`, {
        method,
        headers,
        body: body === undefined ? undefined : JSON.stringify(body),
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      });
    } catch (error) {
      // Network down, DNS failure or timeout: never crash, just report.
      throw new HeatzyError(
        `Heatzy cloud unreachable (${error?.name ?? 'Error'}: ${error?.message ?? error})`,
      );
    }

    const text = await response.text();
    let data = null;
    if (text) {
      try {
        data = JSON.parse(text);
      } catch {
        data = null;
      }
    }

    if (!response.ok) {
      const error = new HeatzyError(
        `Heatzy API ${method} ${path} failed: HTTP ${response.status}${data?.error_message ? ` (${data.error_message})` : ''}`,
        { status: response.status, code: data?.error_code ?? null },
      );
      if (auth && retryOnAuthError && error.isAuthError) {
        this.token = null;
        return this.request(method, path, { body, auth, retryOnAuthError: false });
      }
      throw error;
    }
    return data;
  }

  async getToken() {
    if (this.token && this.tokenExpiresAt - TOKEN_REFRESH_MARGIN_MS > this.now()) {
      return this.token;
    }
    // Several accessories may ask at once: share a single login call.
    this.loginPromise ??= this.login().finally(() => {
      this.loginPromise = null;
    });
    return this.loginPromise;
  }

  async login() {
    const data = await this.request('POST', '/app/login', {
      auth: false,
      body: { username: this.username, password: this.password, lang: 'en' },
    });
    if (!data?.token) {
      throw new HeatzyError('Heatzy login answered without a token');
    }
    this.token = data.token;
    // expire_at is in seconds. Default to 1 day if missing.
    this.tokenExpiresAt = data.expire_at ? data.expire_at * 1000 : this.now() + 24 * 3600 * 1000;
    return this.token;
  }

  /** Lists the modules bound to the account. */
  async listDevices() {
    const devices = [];
    const limit = 100;
    for (let skip = 0; ; skip += limit) {
      const data = await this.request('GET', `/app/bindings?limit=${limit}&skip=${skip}`);
      const page = Array.isArray(data?.devices) ? data.devices : [];
      devices.push(...page);
      if (page.length < limit) {
        break;
      }
    }
    return devices.map((d) => ({
      did: d.did,
      name: d.dev_alias || d.product_name || d.did,
      productName: d.product_name ?? 'unknown',
      productKey: d.product_key ?? null,
      online: d.is_online !== false,
    }));
  }

  /** Latest state of a module: { mode (raw), programmeOn, online, updatedAt }. */
  async getState(did) {
    const data = await this.request('GET', `/app/devdata/${encodeURIComponent(did)}/latest`);
    const attr = data?.attr ?? {};
    return {
      rawMode: attr.mode,
      programmeOn: attr.timer_switch === 1 || attr.timer_switch === true,
      updatedAt: typeof data?.updated_at === 'number' ? data.updated_at * 1000 : null,
    };
  }

  /** Sends attributes to a module, e.g. { mode: 1, timer_switch: 0 }. */
  async control(did, attrs) {
    await this.request('POST', `/app/control/${encodeURIComponent(did)}`, { body: { attrs } });
  }
}
