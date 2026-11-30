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
  closed = false;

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
  fail(): void {
    this.readyState = 3;
    this.onerror?.({ type: "error" });
    this.onclose?.({ type: "close", code: 1006 });
  }
  send(data: unknown): void {
    this.sent.push(data);
  }
  close(): void {
    this.closed = true;
    this.readyState = 3;
    this.onclose?.({ type: "close", code: 1000 });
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
    retryNativeAfterMs: 60_000,
  });
  const connect = () => {
    const socket = new Socket("wss://backend/sync");
    const events: string[] = [];
    socket.onopen = () => events.push("open");
    socket.onmessage = (event) => events.push(`message:${event.data}`);
    socket.onerror = () => events.push("error");
    socket.onclose = () => events.push("close");
    return { socket, events };
  };
  return { Native, Proxied, connect };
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
    Native.created[0]?.message("hello");
    socket.send("ping");
    vi.advanceTimersByTime(10_000);

    expect(events).toEqual(["open", "message:hello"]);
    expect(Native.created[0]?.sent).toEqual(["ping"]);
    expect(Proxied.created).toHaveLength(0);
  });

  it("switches to the proxy when the direct connection is refused, without reporting a failure", () => {
    const { Native, Proxied, connect } = setup();
    const { socket, events } = connect();
    Native.created[0]?.fail();
    Proxied.created[0]?.open();
    Proxied.created[0]?.message("hello");

    expect(events).toEqual(["open", "message:hello"]);
    expect(socket.readyState).toBe(1);
  });

  it("switches to the proxy when the direct connection stays silent", () => {
    const { Native, Proxied, connect } = setup();
    const { events } = connect();
    vi.advanceTimersByTime(3_000);
    Proxied.created[0]?.open();

    expect(Native.created[0]?.closed).toBe(true);
    expect(events).toEqual(["open"]);
  });

  it("goes straight to the proxy afterwards, and tries the direct connection again later", () => {
    const { Native, Proxied, connect } = setup();
    connect();
    Native.created[0]?.fail();
    Proxied.created[0]?.open();

    connect();
    expect(Native.created).toHaveLength(1);
    expect(Proxied.created).toHaveLength(2);

    vi.advanceTimersByTime(60_000);
    connect();
    expect(Native.created).toHaveLength(2);
  });

  it("tries the direct connection again once the proxy cannot be reached", () => {
    const { Native, Proxied, connect } = setup();
    const { events } = connect();
    Native.created[0]?.fail();
    Proxied.created[0]?.fail();
    expect(events).toEqual(["error", "close"]);

    connect();
    expect(Native.created).toHaveLength(2);
  });

  it("uses the proxy after two direct connections that opened and never carried a frame", () => {
    const { Native, Proxied, connect } = setup();
    for (const index of [0, 1]) {
      connect();
      Native.created[index]?.open();
      Native.created[index]?.fail();
    }
    connect();

    expect(Native.created).toHaveLength(2);
    expect(Proxied.created).toHaveLength(1);
  });

  it("closes without falling back when the caller closes before the connection opens", () => {
    const { Proxied, connect } = setup();
    const { socket, events } = connect();
    socket.close();
    vi.advanceTimersByTime(10_000);

    expect(events).toEqual(["close"]);
    expect(Proxied.created).toHaveLength(0);
  });
});
