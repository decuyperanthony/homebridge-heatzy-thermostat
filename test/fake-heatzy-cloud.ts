// In-memory imitation of the Heatzy (Gizwits) cloud, over real HTTP, for tests only.
import { once } from 'node:events';
import http from 'node:http';
import { setTimeout as sleep } from 'node:timers/promises';

export const FAKE_USERNAME = 'test@example.com';
export const FAKE_PASSWORD = 'correct horse battery staple';

const WIRE_MODES: ReadonlySet<unknown> = new Set(['cft', 'cft1', 'cft2', 'eco', 'fro', 'stop']);

export type FakeModule = {
  readonly did: string;
  readonly dev_alias: string;
  readonly product_name: string;
  mode: string | number;
  timer_switch: number;
};

export type ControlCall = {
  readonly did: string;
  readonly attrs: Readonly<Record<string, unknown>>;
};

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const parseBody = (raw: string): unknown => {
  try {
    return raw === '' ? null : JSON.parse(raw);
  } catch {
    return null;
  }
};

export const defaultModules = (): FakeModule[] => [
  {
    did: 'did-chambre',
    dev_alias: 'Chambre',
    product_name: 'Pilote_SoC',
    mode: 'eco',
    timer_switch: 0,
  },
  {
    did: 'did-salon',
    dev_alias: 'Salon',
    product_name: 'Pilote_SoC',
    mode: 'cft',
    timer_switch: 0,
  },
];

export class FakeHeatzyCloud {
  /** Answers 503 to everything, like a cloud outage. */
  down = false;
  /** Answers 200 to this many writes without applying them, like a module that drops one. */
  droppedWrites = 0;
  /** Waits this long before answering, to test timeouts. */
  delayMs = 0;
  tokenTtlSeconds = 3600;
  logins = 0;
  loginAttempts = 0;
  readonly controls: ControlCall[] = [];
  readonly modules: Map<string, FakeModule>;
  readonly #tokens = new Set<string>();
  readonly #server: http.Server;

  private constructor(modules: readonly FakeModule[]) {
    this.modules = new Map(modules.map((module) => [module.did, module]));
    this.#server = http.createServer((request, response) => {
      void this.#handle(request, response);
    });
  }

  static async start(modules: readonly FakeModule[] = defaultModules()): Promise<FakeHeatzyCloud> {
    const cloud = new FakeHeatzyCloud(modules);
    cloud.#server.listen(0, '127.0.0.1');
    await once(cloud.#server, 'listening');
    return cloud;
  }

  get url(): string {
    const address = this.#server.address();
    const port = typeof address === 'object' && address !== null ? address.port : 0;
    return `http://127.0.0.1:${String(port)}`;
  }

  module(did: string): FakeModule {
    const module = this.modules.get(did);
    if (!module) {
      throw new Error(`No fake module ${did}`);
    }
    return module;
  }

  revokeTokens(): void {
    this.#tokens.clear();
  }

  async close(): Promise<void> {
    this.#server.close();
    this.#server.closeAllConnections();
    await once(this.#server, 'close');
  }

  async #handle(request: http.IncomingMessage, response: http.ServerResponse): Promise<void> {
    const send = (status: number, body: unknown): void => {
      response.writeHead(status, { 'Content-Type': 'application/json' });
      response.end(JSON.stringify(body));
    };

    let raw = '';
    for await (const chunk of request) {
      raw += String(chunk);
    }
    if (this.delayMs > 0) {
      await sleep(this.delayMs);
    }
    if (this.down) {
      send(503, { error_message: 'maintenance' });
      return;
    }

    const body = parseBody(raw);
    const url = new URL(request.url ?? '/', 'http://fake');

    if (request.method === 'POST' && url.pathname === '/app/login') {
      this.loginAttempts += 1;
      if (
        !isRecord(body) ||
        body['username'] !== FAKE_USERNAME ||
        body['password'] !== FAKE_PASSWORD
      ) {
        send(400, { error_code: 9005, error_message: 'user not exist or password wrong' });
        return;
      }
      this.logins += 1;
      const token = `token-${String(this.logins)}`;
      this.#tokens.add(token);
      send(200, { token, expire_at: Math.floor(Date.now() / 1000) + this.tokenTtlSeconds });
      return;
    }

    const token = request.headers['x-gizwits-user-token'];
    if (typeof token !== 'string' || !this.#tokens.has(token)) {
      send(400, { error_code: 9004, error_message: 'token invalid' });
      return;
    }

    if (request.method === 'GET' && url.pathname === '/app/bindings') {
      const skip = Number(url.searchParams.get('skip') ?? 0);
      const limit = Number(url.searchParams.get('limit') ?? 20);
      const devices = [...this.modules.values()].map(({ did, dev_alias, product_name }) => ({
        did,
        dev_alias,
        product_name,
        product_key: 'fake-product-key',
        is_online: true,
      }));
      send(200, { devices: devices.slice(skip, skip + limit) });
      return;
    }

    const latest = /^\/app\/devdata\/([^/]+)\/latest$/.exec(url.pathname);
    if (request.method === 'GET' && latest?.[1] !== undefined) {
      const module = this.modules.get(decodeURIComponent(latest[1]));
      if (!module) {
        send(404, { error_message: 'no such device' });
        return;
      }
      send(200, {
        did: module.did,
        updated_at: Math.floor(Date.now() / 1000),
        attr: { mode: module.mode, timer_switch: module.timer_switch },
      });
      return;
    }

    const control = /^\/app\/control\/([^/]+)$/.exec(url.pathname);
    if (request.method === 'POST' && control?.[1] !== undefined) {
      const module = this.modules.get(decodeURIComponent(control[1]));
      const attrs = isRecord(body) ? body['attrs'] : undefined;
      if (!module || !isRecord(attrs)) {
        send(404, { error_message: 'no such device' });
        return;
      }
      this.controls.push({ did: module.did, attrs });
      // Like a real Pilote_Soc (checked on 24/11/2026): a write mixing `mode` with another
      // attribute, or with an unknown mode, is answered 200 and ignored.
      if (this.droppedWrites > 0) {
        this.droppedWrites -= 1;
        send(200, {});
        return;
      }
      const keys = Object.keys(attrs);
      if (keys.includes('mode') && (keys.length > 1 || !WIRE_MODES.has(attrs['mode']))) {
        send(200, {});
        return;
      }
      const { mode, timer_switch: timerSwitch } = attrs;
      if (typeof mode === 'string') {
        module.mode = mode;
      }
      if (typeof timerSwitch === 'number') {
        module.timer_switch = timerSwitch;
      }
      send(200, {});
      return;
    }

    send(404, { error_message: 'not found' });
  }
}
