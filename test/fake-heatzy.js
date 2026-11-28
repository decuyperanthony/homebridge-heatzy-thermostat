// Tiny in-memory imitation of the Heatzy (Gizwits) cloud, for tests only.
import http from 'node:http';

const MODES = new Set(['cft', 'eco', 'fro', 'stop', 'cft1', 'cft2']);

export async function startFakeHeatzy({ devices, tokenTtlSeconds = 3600 } = {}) {
  const state = {
    logins: 0,
    controls: [],
    down: false,
    tokens: new Set(),
    devices: new Map(
      (
        devices ?? [
          { did: 'did-chambre', dev_alias: 'Chambre', mode: 'eco', timer_switch: 0 },
          { did: 'did-salon', dev_alias: 'Salon', mode: 'cft', timer_switch: 0 },
        ]
      ).map((d) => [d.did, { product_name: 'Pilote_SoC', ...d }]),
    ),
  };

  const server = http.createServer(async (req, res) => {
    const send = (status, body) => {
      res.writeHead(status, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(body));
    };
    if (state.down) {
      return send(503, { error_message: 'maintenance' });
    }
    let raw = '';
    for await (const chunk of req) raw += chunk;
    const body = raw ? JSON.parse(raw) : null;
    const url = new URL(req.url, 'http://x');

    if (req.method === 'POST' && url.pathname === '/app/login') {
      if (body?.username !== 'test@example.com' || body?.password !== 'secret') {
        return send(400, { error_code: 9005, error_message: 'user not exist or password wrong' });
      }
      state.logins += 1;
      const token = `tok-${state.logins}`;
      state.tokens.add(token);
      return send(200, {
        token,
        uid: 'u1',
        expire_at: Math.floor(Date.now() / 1000) + tokenTtlSeconds,
      });
    }

    if (!state.tokens.has(req.headers['x-gizwits-user-token'])) {
      return send(400, { error_code: 9004, error_message: 'token invalid' });
    }

    if (req.method === 'GET' && url.pathname === '/app/bindings') {
      const skip = Number(url.searchParams.get('skip') ?? 0);
      const limit = Number(url.searchParams.get('limit') ?? 20);
      const all = [...state.devices.values()].map((d) => ({
        did: d.did,
        dev_alias: d.dev_alias,
        product_name: d.product_name,
        product_key: 'pk',
        is_online: true,
      }));
      return send(200, { devices: all.slice(skip, skip + limit) });
    }

    let m = url.pathname.match(/^\/app\/devdata\/([^/]+)\/latest$/);
    if (req.method === 'GET' && m) {
      const d = state.devices.get(decodeURIComponent(m[1]));
      if (!d) return send(404, { error_message: 'no device' });
      return send(200, {
        did: d.did,
        updated_at: Math.floor(Date.now() / 1000),
        attr: { mode: d.mode, timer_switch: d.timer_switch },
      });
    }

    m = url.pathname.match(/^\/app\/control\/([^/]+)$/);
    if (req.method === 'POST' && m) {
      const d = state.devices.get(decodeURIComponent(m[1]));
      if (!d) return send(404, { error_message: 'no device' });
      state.controls.push({ did: d.did, attrs: body.attrs });
      // Like the real Pilote_Soc (checked 24/11/2026): a write mixing mode with
      // another attribute, or with an unknown mode, is answered 200 but ignored.
      const keys = Object.keys(body.attrs);
      if (keys.includes('mode') && (keys.length > 1 || !MODES.has(body.attrs.mode))) {
        return send(200, {});
      }
      if (body.attrs.mode !== undefined) d.mode = body.attrs.mode;
      if (body.attrs.timer_switch !== undefined) d.timer_switch = body.attrs.timer_switch;
      return send(200, {});
    }

    send(404, { error_message: 'not found' });
  });

  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  return {
    url: `http://127.0.0.1:${port}`,
    state,
    revokeTokens: () => state.tokens.clear(),
    close: () => new Promise((resolve) => server.close(resolve)),
  };
}
