import { BaseConvexClient } from "convex/browser";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createFallbackWebSocketClass } from "../src/fallback-socket";

class FakeSocket {
  static created: FakeSocket[] = [];
  onopen: ((event: unknown) => void) | null = null;
  onmessage: ((event: unknown) => void) | null = null;
  onerror: ((event: unknown) => void) | null = null;
  onclose: ((event: unknown) => void) | null = null;
  readyState = 0;
  sent: unknown[] = [];
  closeCodes: (number | undefined)[] = [];

  constructor(readonly url: string) {
    (this.constructor as typeof FakeSocket).created.push(this);
  }
  open(): void {
    this.readyState = 1;
    this.onopen?.({ type: "open" });
  }
  message(data: string): void {
    this.onmessage?.({ type: "message", data });
  }
  drop(): void {
    this.readyState = 3;
    this.onerror?.({ type: "error" });
    this.onclose?.({ type: "close", code: 1006 });
  }
  send(data: unknown): void {
    this.sent.push(data);
  }
  close(code?: number): void {
    this.closeCodes.push(code);
    this.readyState = 2;
    setTimeout(() => {
      this.readyState = 3;
      this.onclose?.({ type: "close", code: code ?? 1000 });
    }, 0);
  }
}

function setup() {
  class Native extends FakeSocket {
    static override created: FakeSocket[] = [];
  }
  class Proxied extends FakeSocket {
    static override created: FakeSocket[] = [];
  }
  const Socket = createFallbackWebSocketClass({
    native: Native as unknown as typeof WebSocket,
    proxied: Proxied as unknown as typeof WebSocket,
    openTimeoutMs: 3_000,
    connectTimeoutMs: 30_000,
    firstFrameTimeoutMs: 20_000,
    retryNativeAfterMs: 300_000,
  });
  const connect = () => {
    const socket = new Socket("wss://backend/sync");
    const events: string[] = [];
    socket.onopen = () => events.push("open");
    socket.onmessage = (event) => events.push(`message:${event.data}`);
    socket.onerror = () => events.push("error");
    socket.onclose = (event) => events.push(`close:${event.code}`);
    return { socket, events };
  };
  const startsOn = () => {
    const before = { native: Native.created.length, proxy: Proxied.created.length };
    const { socket } = connect();
    const path = Native.created.length > before.native ? "native" : "proxy";
    socket.close();
    return path;
  };
  return { Native, Proxied, Socket, connect, startsOn };
}

beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
});

describe("one connection", () => {
  it("stays on the direct connection when it opens and answers", () => {
    const { Native, Proxied, connect } = setup();
    const { socket, events } = connect();
    Native.created[0]?.open();
    socket.send("ping");
    Native.created[0]?.message("pong");
    vi.advanceTimersByTime(120_000);

    expect(events).toEqual(["open", "message:pong"]);
    expect(Native.created[0]?.sent).toEqual(["ping"]);
    expect(Proxied.created).toHaveLength(0);
  });

  it("carries a refused attempt through the proxy without reporting a failure", () => {
    const { Native, Proxied, connect } = setup();
    const { socket, events } = connect();
    Native.created[0]?.drop();
    Proxied.created[0]?.open();
    Proxied.created[0]?.message("hello");

    expect(events).toEqual(["open", "message:hello"]);
    expect(socket.readyState).toBe(1);
  });

  it("starts the proxy beside a slow direct connection and keeps the first to open", () => {
    const { Native, Proxied, connect, startsOn } = setup();
    const { events } = connect();
    vi.advanceTimersByTime(3_000);
    expect(Proxied.created).toHaveLength(1);
    Native.created[0]?.open();
    Proxied.created[0]?.open();

    expect(events).toEqual(["open"]);
    expect(Proxied.created[0]?.closeCodes).toHaveLength(1);
    expect(startsOn()).toBe("native");
  });

  it("reports one failure when neither path opens", () => {
    const { Native, Proxied, connect, startsOn } = setup();
    const { socket, events } = connect();
    Native.created[0]?.drop();
    Proxied.created[0]?.drop();

    expect(events).toEqual(["error", "close:1006"]);
    expect(socket.readyState).toBe(3);
    expect(startsOn()).toBe("native");
  });

  it("stops waiting for a direct connection that never opens after the proxy failed", () => {
    const { Native, Proxied, connect } = setup();
    const { events } = connect();
    vi.advanceTimersByTime(3_000);
    Proxied.created[0]?.drop();
    expect(events).toEqual([]);
    vi.advanceTimersByTime(27_000);

    expect(events).toEqual(["error", "close:1006"]);
    expect(Native.created[0]?.closeCodes).toHaveLength(1);
    vi.advanceTimersByTime(1);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("reports a failure when the proxy cannot even be started", async () => {
    const { Native } = setup();
    const Socket = createFallbackWebSocketClass({
      native: Native as unknown as typeof WebSocket,
      proxied: class {
        constructor() {
          throw new Error("no EventSource");
        }
      } as unknown as typeof WebSocket,
    });
    const socket = new Socket("wss://backend/sync");
    const events: string[] = [];
    socket.onerror = () => events.push("error");
    socket.onclose = (event) => events.push(`close:${event.code}`);
    Native.created[0]?.drop();
    await Promise.resolve();

    expect(events).toEqual(["error", "close:1006"]);
    expect(socket.readyState).toBe(3);
  });

  it("closes once, and later, when the caller closes before anything opened", async () => {
    const { Native, Proxied, connect } = setup();
    const { socket, events } = connect();
    socket.close();
    socket.close();

    expect(events).toEqual([]);
    expect(socket.readyState).toBe(2);
    await Promise.resolve();
    vi.advanceTimersByTime(60_000);

    expect(events).toEqual(["close:1006"]);
    expect(Native.created[0]?.closeCodes).toHaveLength(1);
    expect(Proxied.created).toHaveLength(0);
  });

  it("calls the handlers assigned at the time of the event", () => {
    const { Native, connect } = setup();
    const { socket, events } = connect();
    socket.onopen = () => events.push("reassigned");
    Native.created[0]?.open();

    expect(events).toEqual(["reassigned"]);
  });

  it("leaves another connection of the same class alone", () => {
    const { Native, Proxied, connect } = setup();
    const first = connect();
    const second = connect();
    vi.advanceTimersByTime(3_000);
    Native.created[0]?.open();
    Proxied.created[1]?.open();

    expect(first.events).toEqual(["open"]);
    expect(second.events).toEqual(["open"]);
  });
});

describe("which path the next connection starts on", () => {
  it("is the direct one after a single refusal, and the proxy after two in a row", () => {
    const { Native, Proxied, connect, startsOn } = setup();
    connect();
    Native.created[0]?.drop();
    Proxied.created[0]?.open();

    connect();
    expect(Native.created).toHaveLength(2);
    Native.created[1]?.drop();

    expect(startsOn()).toBe("proxy");
  });

  it("is the proxy once it outran the direct path and the backend answered, for a while", () => {
    const { Native, Proxied, connect, startsOn } = setup();
    const { socket } = connect();
    vi.advanceTimersByTime(3_000);
    Proxied.created[0]?.open();
    expect(Native.created[0]?.closeCodes).toHaveLength(1);
    socket.send("connect");
    Proxied.created[0]?.message("first");

    expect(startsOn()).toBe("proxy");
    vi.advanceTimersByTime(300_000);
    expect(startsOn()).toBe("native");
  });

  it("stays direct when the proxy outran it on a connection nobody used", () => {
    const { Proxied, connect, startsOn } = setup();
    const { socket } = connect();
    socket.onopen = () => socket.close();
    vi.advanceTimersByTime(3_000);
    Proxied.created[0]?.open();

    expect(startsOn()).toBe("native");
  });

  it("is the proxy after a direct connection opened and answered nothing", () => {
    const { Native, connect, startsOn } = setup();
    const { socket, events } = connect();
    Native.created[0]?.open();
    socket.send("connect");
    vi.advanceTimersByTime(20_000);

    expect(events).toEqual(["open", "close:4000"]);
    expect(socket.readyState).toBe(3);
    expect(Native.created[0]?.closeCodes).toEqual([4000]);
    expect(startsOn()).toBe("proxy");
  });

  it("is the proxy after two direct connections were cut off before the backend answered", () => {
    const { Native, connect, startsOn } = setup();
    for (const attempt of [0, 1]) {
      const { socket } = connect();
      Native.created[attempt]?.open();
      socket.send("connect");
      Native.created[attempt]?.drop();
    }

    expect(startsOn()).toBe("proxy");
  });

  it("only waits for the first frame, however long later answers take", () => {
    const { Native, connect } = setup();
    const { socket, events } = connect();
    Native.created[0]?.open();
    socket.send("connect");
    Native.created[0]?.message("first");
    socket.send("slow request");
    vi.advanceTimersByTime(120_000);

    expect(events).toEqual(["open", "message:first"]);
  });

  it("is the direct one again when the preferred proxy opens and answers nothing", () => {
    const { Native, Proxied, connect, startsOn } = setup();
    connect();
    Native.created[0]?.drop();
    connect();
    Native.created[1]?.drop();
    const viaProxy = connect();
    expect(Native.created).toHaveLength(2);
    Proxied.created.at(-1)?.open();
    viaProxy.socket.send("connect");
    Proxied.created.at(-1)?.drop();

    expect(viaProxy.events).toEqual(["open", "error", "close:1006"]);
    expect(startsOn()).toBe("native");
  });

  it.each(["proxy", "native"])(
    "is the direct one when both paths fail, with the %s failing first",
    (first) => {
      const { Native, Proxied, connect, startsOn } = setup();
      connect();
      Native.created[0]?.drop();
      Proxied.created[0]?.open();
      connect();
      vi.advanceTimersByTime(3_000);
      const [early, late] =
        first === "proxy"
          ? [Proxied.created[1], Native.created[1]]
          : [Native.created[1], Proxied.created[1]];
      early?.drop();
      late?.drop();

      expect(startsOn()).toBe("native");
    },
  );

  it("does not cut a quiet direct connection short for a proxy that just failed", () => {
    const { Native, Proxied, connect } = setup();
    connect();
    Native.created[0]?.drop();
    Proxied.created[0]?.drop();
    const { socket, events } = connect();
    Native.created[1]?.open();
    socket.send("connect");
    vi.advanceTimersByTime(25_000);
    Native.created[1]?.message("late");

    expect(events).toEqual(["open", "message:late"]);
  });
});

describe("driven by Convex clients", () => {
  const convexClient = (Socket: typeof WebSocket) =>
    new BaseConvexClient("https://app.convex.geomesh.de", () => {}, {
      webSocketConstructor: Socket,
      unsavedChangesWarning: false,
    });

  it("moves a direct connection that opens and then stalls to the proxy", async () => {
    const { Native, Proxied, Socket } = setup();
    const client = convexClient(Socket);
    await vi.advanceTimersByTimeAsync(10);
    Native.created[0]?.open();
    await vi.advanceTimersByTimeAsync(40_000);

    expect(Native.created).toHaveLength(1);
    expect(Proxied.created.length).toBeGreaterThan(0);
    Proxied.created.at(-1)?.open();
    expect(Proxied.created.at(-1)?.sent.length).toBeGreaterThan(0);
    const closed = client.close();
    await vi.advanceTimersByTimeAsync(1_000);
    await closed;
  });

  it("serves two clients that share one class", async () => {
    const { Native, Proxied, Socket } = setup();
    const first = convexClient(Socket);
    const second = convexClient(Socket);
    await vi.advanceTimersByTimeAsync(3_500);
    Native.created[0]?.open();
    Proxied.created[1]?.open();

    expect(Native.created[0]?.sent.length).toBeGreaterThan(0);
    expect(Proxied.created[1]?.sent.length).toBeGreaterThan(0);
    expect(Native.created[0]?.closeCodes).toHaveLength(0);
    const closed = Promise.all([first.close(), second.close()]);
    await vi.advanceTimersByTimeAsync(1_000);
    await closed;
  });

  it("finishes closing a client whose connection never opened", async () => {
    const { Proxied, Socket } = setup();
    const client = convexClient(Socket);
    await vi.advanceTimersByTimeAsync(3_500);
    const closed = client.close();
    Proxied.created[0]?.drop();
    await vi.advanceTimersByTimeAsync(30_000);

    await closed;
  });
});
