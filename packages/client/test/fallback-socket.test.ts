import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createFallbackWebSocketClass } from "../src/fallback-socket";
import { setup } from "./fakes";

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

  it("tries the proxy again beside a direct connection that still has not opened", () => {
    const { Proxied, connect } = setup();
    const { events } = connect();
    vi.advanceTimersByTime(3_000);
    Proxied.created[0]?.drop();
    vi.advanceTimersByTime(3_000);
    Proxied.created[1]?.open();

    expect(events).toEqual(["open"]);
  });

  it("starts the proxy by half the connect limit at the latest", () => {
    const { Native, Proxied } = setup();
    const Socket = createFallbackWebSocketClass({
      native: Native as unknown as typeof WebSocket,
      proxied: Proxied as unknown as typeof WebSocket,
      openTimeoutMs: 25_000,
      connectTimeoutMs: 30_000,
    });
    new Socket("wss://backend/sync");
    vi.advanceTimersByTime(15_000);

    expect(Proxied.created).toHaveLength(1);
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

  it("reports one close when the caller closes from its error handler", async () => {
    const { Native, Proxied, connect } = setup();
    const { socket, events } = connect();
    socket.onerror = () => socket.close();
    Native.created[0]?.drop();
    Proxied.created[0]?.drop();
    await Promise.resolve();

    expect(events).toEqual(["close:1006"]);
  });

  it("stops waiting for an answer once the caller closed", () => {
    const { Native, connect } = setup();
    const { socket, events } = connect();
    Native.created[0]?.open();
    socket.close();
    socket.send("late");
    vi.advanceTimersByTime(60_000);

    expect(events).toEqual(["open", "close:1000"]);
  });

  it("is over once the other side closed", () => {
    const { Native, connect } = setup();
    const { socket, events } = connect();
    Native.created[0]?.open();
    Native.created[0]?.drop();
    expect(() => socket.send("late")).toThrow();
    vi.advanceTimersByTime(60_000);

    expect(events).toEqual(["open", "error", "close:1006"]);
    expect(socket.readyState).toBe(3);
  });

  it("bounds a proxy-only connection too, and leaves a quiet one to the caller", () => {
    const { Proxied } = setup();
    const Socket = createFallbackWebSocketClass({
      proxied: Proxied as unknown as typeof WebSocket,
    });
    const listen = (socket: WebSocket) => {
      const events: string[] = [];
      socket.onopen = () => events.push("open");
      socket.onclose = (event) => events.push(`close:${event.code}`);
      return events;
    };
    const neverOpens = listen(new Socket("wss://backend/sync"));
    vi.advanceTimersByTime(30_000);
    expect(neverOpens).toEqual(["close:1006"]);

    const quiet = new Socket("wss://backend/sync");
    const quietEvents = listen(quiet);
    Proxied.created[1]?.open();
    quiet.send("connect");
    vi.advanceTimersByTime(120_000);
    expect(quietEvents).toEqual(["open"]);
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
