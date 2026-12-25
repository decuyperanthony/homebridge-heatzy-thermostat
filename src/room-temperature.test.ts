import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fakeLog, manualClock } from '../test/helpers.js';
import {
  celsiusFromMatter,
  matterServerReader,
  RoomTemperaturePoller,
  RoomTemperatures,
  temperaturePath,
  type ReadAttribute,
} from './room-temperature.js';

describe('celsiusFromMatter', () => {
  it.each([
    [2163, 21.6],
    [1990, 19.9],
    [-500, -5],
    [0, 0],
  ])('reads %d hundredths as %d °C', (raw, expected) => {
    expect(celsiusFromMatter(raw)).toBe(expected);
  });

  it.each([[undefined], [null], ['21'], [Number.NaN], [9_999], [-9_999]])('refuses %s', (raw) => {
    expect(celsiusFromMatter(raw)).toBeNull();
  });
});

describe('temperaturePath', () => {
  it('points at the measured value of the temperature cluster', () => {
    expect(temperaturePath(1)).toBe('1/1026/0');
  });
});

describe('RoomTemperatures', () => {
  it('forgets a temperature that is too old', () => {
    const clock = manualClock();
    const temperatures = new RoomTemperatures({ staleAfterMs: 60_000, now: clock.now });
    expect(temperatures.read('did-salon')).toBeNull();

    temperatures.record('did-salon', 21.5);
    expect(temperatures.read('did-salon')).toBe(21.5);

    clock.advance(60_000);
    expect(temperatures.read('did-salon')).toBe(21.5);
    clock.advance(1);
    expect(temperatures.read('did-salon')).toBeNull();
  });
});

describe('RoomTemperaturePoller', () => {
  const targets = [
    { did: 'did-salon', nodeId: 9, endpoint: 1 },
    { did: 'did-chambre', nodeId: 8, endpoint: 1 },
  ];

  const setup = (read: ReadAttribute) => {
    const temperatures = new RoomTemperatures({ staleAfterMs: 900_000 });
    const log = fakeLog();
    const onUpdate = vi.fn();
    const poller = new RoomTemperaturePoller({
      read: vi.fn(read),
      temperatures,
      targets: () => targets,
      intervalMs: 60_000,
      log,
      onUpdate,
    });
    return { temperatures, log, onUpdate, poller };
  };

  it('records the temperature of each room and tells the accessory', async () => {
    const { temperatures, onUpdate, poller } = setup(({ nodeId }) =>
      Promise.resolve(nodeId === 9 ? 2163 : 1990),
    );

    await poller.pollOnce();

    expect(temperatures.read('did-salon')).toBe(21.6);
    expect(temperatures.read('did-chambre')).toBe(19.9);
    expect(onUpdate.mock.calls).toEqual([['did-salon'], ['did-chambre']]);
  });

  it('leaves a room alone when its sensor does not answer, and warns once', async () => {
    const { temperatures, log, onUpdate, poller } = setup(({ nodeId }) =>
      Promise.resolve(nodeId === 9 ? undefined : 1990),
    );

    await poller.pollOnce();
    await poller.pollOnce();

    expect(temperatures.read('did-salon')).toBeNull();
    expect(temperatures.read('did-chambre')).toBe(19.9);
    expect(onUpdate.mock.calls.filter(([did]) => did === 'did-salon')).toEqual([]);
    expect(log.warn).toHaveBeenCalledTimes(1);
  });

  it('says so once when the sensor is back', async () => {
    let answer: unknown = undefined;
    const { temperatures, log, poller } = setup(() => Promise.resolve(answer));

    await poller.pollOnce();
    answer = 2000;
    await poller.pollOnce();

    expect(temperatures.read('did-salon')).toBe(20);
    expect(log.info).toHaveBeenCalledWith(expect.stringContaining('is back: 20 °C'));
  });

  describe('schedule', () => {
    beforeEach(() => {
      vi.useFakeTimers();
    });
    afterEach(() => {
      vi.useRealTimers();
    });

    it('reads again every interval until stopped', async () => {
      const read = vi.fn<ReadAttribute>(() => Promise.resolve(2000));
      const poller = new RoomTemperaturePoller({
        read,
        temperatures: new RoomTemperatures({ staleAfterMs: 900_000 }),
        targets: () => targets,
        intervalMs: 60_000,
        log: fakeLog(),
        onUpdate: vi.fn(),
      });

      poller.start();
      await vi.advanceTimersByTimeAsync(0);
      expect(read).toHaveBeenCalledTimes(2);

      await vi.advanceTimersByTimeAsync(60_000);
      expect(read).toHaveBeenCalledTimes(4);

      poller.stop();
      await vi.advanceTimersByTimeAsync(10 * 60_000);
      expect(read).toHaveBeenCalledTimes(4);
    });

    it('keeps going after an unexpected exception', async () => {
      const read = vi.fn<ReadAttribute>(() => Promise.reject(new TypeError('boom')));
      const log = fakeLog();
      const poller = new RoomTemperaturePoller({
        read,
        temperatures: new RoomTemperatures({ staleAfterMs: 900_000 }),
        targets: () => targets,
        intervalMs: 60_000,
        log,
        onUpdate: vi.fn(),
      });

      poller.start();
      await vi.advanceTimersByTimeAsync(0);
      expect(log.error).toHaveBeenCalledWith(expect.stringContaining('boom'));

      read.mockResolvedValue(2000);
      await vi.advanceTimersByTimeAsync(60_000);
      expect(read.mock.calls.length).toBeGreaterThan(1);
      poller.stop();
    });
  });
});

type Script = (socket: FakeSocket) => void;

/** A matter-server that does what the test says, in place of the real WebSocket. */
class FakeSocket extends EventTarget {
  static script: Script = () => undefined;
  static throwOnCreate = false;
  readonly sent: unknown[] = [];
  closed = false;

  constructor(readonly url: string) {
    super();
    if (FakeSocket.throwOnCreate) {
      throw new TypeError('bad url');
    }
    queueMicrotask(() => {
      FakeSocket.script(this);
    });
  }

  send(data: string): void {
    this.sent.push(JSON.parse(data));
  }

  close(): void {
    this.closed = true;
  }

  receive(message: unknown): void {
    this.dispatchEvent(new MessageEvent('message', { data: JSON.stringify(message) }));
  }
}

const node = (attributes: Record<string, unknown>) => ({ available: true, attributes });

describe('matterServerReader', () => {
  const read = matterServerReader('ws://127.0.0.1:5580/ws');

  beforeEach(() => {
    FakeSocket.throwOnCreate = false;
    FakeSocket.script = () => undefined;
    vi.stubGlobal('WebSocket', FakeSocket);
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  it('asks for the attribute once the server says hello, and returns its value', async () => {
    let asked: unknown;
    FakeSocket.script = (socket) => {
      socket.receive({ schema_version: 1 });
      asked = socket.sent[0];
      socket.receive({ message_id: 'other', result: node({ '1/1026/0': 1 }) });
      socket.receive({ message_id: 'read', result: node({ '1/1026/0': 2163 }) });
    };

    expect(await read({ nodeId: 9, path: '1/1026/0' })).toBe(2163);
    expect(asked).toEqual({
      message_id: 'read',
      command: 'get_node',
      args: { node_id: 9 },
    });
  });

  it('gives undefined for a sensor that is gone, whatever its last value was', async () => {
    FakeSocket.script = (socket) => {
      socket.receive({ schema_version: 1 });
      socket.receive({
        message_id: 'read',
        result: { ...node({ '1/1026/0': 2163 }), available: false },
      });
    };

    expect(await read({ nodeId: 9, path: '1/1026/0' })).toBeUndefined();
  });

  it('gives undefined when the answer has no result for the attribute', async () => {
    FakeSocket.script = (socket) => {
      socket.receive({ schema_version: 1 });
      socket.receive({ message_id: 'read', error_code: 1 });
    };

    expect(await read({ nodeId: 9, path: '1/1026/0' })).toBeUndefined();
  });

  it('ignores what is not a message', async () => {
    FakeSocket.script = (socket) => {
      socket.dispatchEvent(new MessageEvent('message', { data: 'not json' }));
      socket.receive('a string');
      socket.receive({ schema_version: 1 });
      socket.receive({ message_id: 'read', result: node({ '1/1026/0': 1990 }) });
    };

    expect(await read({ nodeId: 8, path: '1/1026/0' })).toBe(1990);
  });

  it('gives undefined when the connection fails', async () => {
    FakeSocket.script = (socket) => {
      socket.dispatchEvent(new Event('error'));
    };

    expect(await read({ nodeId: 9, path: '1/1026/0' })).toBeUndefined();
  });

  it('gives undefined when the socket cannot even be opened', async () => {
    FakeSocket.throwOnCreate = true;

    expect(await read({ nodeId: 9, path: '1/1026/0' })).toBeUndefined();
  });

  it('gives up after 20 seconds of silence', async () => {
    vi.useFakeTimers();
    const pending = read({ nodeId: 9, path: '1/1026/0' });

    await vi.advanceTimersByTimeAsync(20_000);

    expect(await pending).toBeUndefined();
  });
});
