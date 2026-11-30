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
  refuse(): void {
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
    firstFrameTimeoutMs: 10_000,
    retryNativeAfterMs: 60_000,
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
  return { Native, Proxied, Socket, connect };
}

beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
});

describe("fallback socket", () => {
  it("stays on the direct connection when it opens", () => {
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
    Native.created[0]?.refuse();
    Proxied.created[0]?.open();
    Proxied.created[0]?.message("hello");

    expect(events).toEqual(["open", "message:hello"]);
    expect(socket.readyState).toBe(1);
  });

  it("tries the direct connection again after one refusal, and skips it after two in a row", () => {
    const { Native, Proxied, connect } = setup();
    connect();
    Native.created[0]?.refuse();
    Proxied.created[0]?.open();

    connect();
    expect(Native.created).toHaveLength(2);
    Native.created[1]?.refuse();
    Proxied.created[1]?.open();

    connect();
    expect(Native.created).toHaveLength(2);
    expect(Proxied.created).toHaveLength(3);
  });

  it("starts the proxy beside a slow direct connection and keeps the first to open", () => {
    const { Native, Proxied, connect } = setup();
    const slow = connect();
    vi.advanceTimersByTime(3_000);
    expect(Proxied.created).toHaveLength(1);
    Native.created[0]?.open();
    Proxied.created[0]?.open();

    expect(slow.events).toEqual(["open"]);
    expect(Proxied.created[0]?.closeCodes).toHaveLength(1);

    connect();
    expect(Native.created).toHaveLength(2);
  });

  it("prefers the proxy for a while once it won, then tries the direct connection again", () => {
    const { Native, Proxied, connect } = setup();
    const { events } = connect();
    vi.advanceTimersByTime(3_000);
    Proxied.created[0]?.open();
    Native.created[0]?.open();

    expect(events).toEqual(["open"]);
    expect(Native.created[0]?.closeCodes).toHaveLength(1);

    connect();
    expect(Native.created).toHaveLength(1);
    vi.advanceTimersByTime(60_000);
    connect();
    expect(Native.created).toHaveLength(2);
  });

  it("gives up a direct connection that answers nothing, and reconnects through the proxy", () => {
    const { Native, Proxied, connect } = setup();
    const { socket, events } = connect();
    Native.created[0]?.open();
    socket.send("connect");
    vi.advanceTimersByTime(10_000);
    vi.advanceTimersByTime(1);

    expect(events).toEqual(["open", "close:4000"]);
    connect();
    expect(Proxied.created).toHaveLength(1);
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

  it("reports one failure when neither path opens, and starts direct next time", () => {
    const { Native, Proxied, connect } = setup();
    const { socket, events } = connect();
    Native.created[0]?.refuse();
    Proxied.created[0]?.refuse();

    expect(events).toEqual(["error", "close:1006"]);
    expect(socket.readyState).toBe(3);
    connect();
    expect(Native.created).toHaveLength(2);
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
    Native.created[0]?.refuse();
    await Promise.resolve();

    expect(events).toEqual(["error", "close:1006"]);
    expect(socket.readyState).toBe(3);
  });

  it("closes without falling back when the caller closes before anything opened", () => {
    const { Native, Proxied, connect } = setup();
    const { socket, events } = connect();
    socket.close();
    vi.advanceTimersByTime(10_000);

    expect(events).toEqual(["close:1000"]);
    expect(Native.created[0]?.closeCodes).toHaveLength(1);
    expect(Proxied.created).toHaveLength(0);
  });

  it("ends an attempt quietly once a newer one has replaced it", () => {
    const { Native, Proxied, connect } = setup();
    const dropped = connect();
    dropped.socket.onopen = () => dropped.socket.close();
    connect();
    vi.advanceTimersByTime(3_000);

    expect(dropped.events).toEqual(["close:1006"]);
    expect(Native.created[0]?.closeCodes).toHaveLength(1);
    expect(Proxied.created).toHaveLength(1);

    connect();
    expect(Native.created).toHaveLength(3);
  });

  it("calls the handlers assigned at the time of the event", () => {
    const { Native, connect } = setup();
    const { socket, events } = connect();
    socket.onopen = () => events.push("reassigned");
    Native.created[0]?.open();

    expect(events).toEqual(["reassigned"]);
  });
});

describe("driven by the Convex client", () => {
  it("moves a direct connection that opens and then stalls to the proxy", async () => {
    const { Native, Proxied, Socket } = setup();
    const client = new BaseConvexClient("https://app.convex.geomesh.de", () => {}, {
      webSocketConstructor: Socket,
      unsavedChangesWarning: false,
    });
    await vi.advanceTimersByTimeAsync(10);
    Native.created[0]?.open();
    await vi.advanceTimersByTimeAsync(30_000);

    expect(Native.created).toHaveLength(1);
    expect(Proxied.created.length).toBeGreaterThan(0);
    Proxied.created.at(-1)?.open();
    const closed = client.close();
    await vi.advanceTimersByTimeAsync(1_000);
    await closed;
  });
});
