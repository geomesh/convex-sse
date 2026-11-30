import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { setup } from "./fakes";

beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
});

describe("waiting for the first answer", () => {
  it("expects no answer before something was sent", () => {
    const { Native, connect } = setup();
    const { events } = connect();
    Native.created[0]?.open();
    vi.advanceTimersByTime(120_000);

    expect(events).toEqual(["open"]);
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

  it("does not take the backend's keep-alive for an answer", () => {
    const { Native, connect, startsOn } = setup();
    const { socket, events } = connect();
    Native.created[0]?.open();
    socket.send("connect");
    vi.advanceTimersByTime(15_000);
    Native.created[0]?.message('{"type":"Ping"}');
    vi.advanceTimersByTime(5_000);

    expect(events).toEqual(["open", 'message:{"type":"Ping"}', "close:4000"]);
    expect(startsOn()).toBe("proxy");
  });

  it("keeps the longer wait when the proxy answered and failed straight after", () => {
    const { Native, Proxied, connect } = setup();
    const first = connect();
    Native.created[0]?.open();
    first.socket.send("connect");
    vi.advanceTimersByTime(20_000);
    const second = connect();
    Proxied.created[0]?.open();
    second.socket.send("connect");
    Proxied.created[0]?.message("first");
    Proxied.created[0]?.drop(true);
    const third = connect();
    Native.created[1]?.open();
    third.socket.send("connect");
    vi.advanceTimersByTime(25_000);
    Native.created[1]?.message("late");

    expect(third.events).toEqual(["open", "message:late"]);
  });

  it("waits the usual time again when the caller closes a proxy connection that had answered", () => {
    const { Native, Proxied, connect } = setup();
    const first = connect();
    Native.created[0]?.open();
    first.socket.send("connect");
    vi.advanceTimersByTime(20_000);
    const second = connect();
    Proxied.created[0]?.open();
    second.socket.send("connect");
    Proxied.created[0]?.message("first");
    second.socket.close();
    vi.advanceTimersByTime(300_000);
    const third = connect();
    Native.created[1]?.open();
    third.socket.send("connect");
    vi.advanceTimersByTime(20_000);

    expect(third.events).toEqual(["open", "close:4000"]);
  });

  it("waits the usual time again once the proxy has served a connection well", () => {
    const { Native, Proxied, connect } = setup();
    const first = connect();
    Native.created[0]?.open();
    first.socket.send("connect");
    vi.advanceTimersByTime(20_000);
    const second = connect();
    Proxied.created[0]?.open();
    second.socket.send("connect");
    Proxied.created[0]?.message("first");
    vi.advanceTimersByTime(300_000);
    const third = connect();
    Native.created[1]?.open();
    third.socket.send("connect");
    vi.advanceTimersByTime(20_000);

    expect(third.events).toEqual(["open", "close:4000"]);
  });

  it("waits twice as long for an answer each time it cut a quiet connection, until one answers", () => {
    const { Native, Proxied, connect } = setup();
    const first = connect();
    Native.created[0]?.open();
    first.socket.send("connect");
    vi.advanceTimersByTime(20_000);
    expect(first.events).toEqual(["open", "close:4000"]);

    const second = connect();
    Proxied.created[0]?.open();
    second.socket.send("connect");
    vi.advanceTimersByTime(39_999);
    expect(second.events).toEqual(["open"]);
    vi.advanceTimersByTime(1);
    expect(second.events).toEqual(["open", "close:4000"]);

    const third = connect();
    Native.created[1]?.open();
    third.socket.send("connect");
    vi.advanceTimersByTime(65_000);
    Native.created[1]?.message("late");
    expect(third.events).toEqual(["open", "message:late"]);

    const fourth = connect();
    Native.created[2]?.open();
    fourth.socket.send("connect");
    vi.advanceTimersByTime(20_000);
    expect(fourth.events).toEqual(["open", "close:4000"]);
  });

  it("does not take a connection that still hears pings for one the caller gave up on", () => {
    const { Native, Proxied, connect, startsOn } = setup();
    const first = connect();
    Native.created[0]?.open();
    first.socket.send("connect");
    vi.advanceTimersByTime(20_000);
    const second = connect();
    Proxied.created[0]?.open();
    second.socket.send("connect");
    vi.advanceTimersByTime(40_000);
    const third = connect();
    Native.created[1]?.open();
    third.socket.send("connect");
    for (let pings = 0; pings < 4; pings += 1) {
      vi.advanceTimersByTime(15_000);
      Native.created[1]?.message('{"type":"Ping"}');
    }
    vi.advanceTimersByTime(10_000);
    third.socket.close();

    expect(startsOn()).toBe("native");
  });

  it("does not take a connection that the caller closed early for a quiet one", () => {
    const { Native, Proxied, connect, startsOn } = setup();
    const first = connect();
    Native.created[0]?.open();
    first.socket.send("connect");
    vi.advanceTimersByTime(20_000);
    const second = connect();
    Proxied.created[0]?.open();
    second.socket.send("connect");
    vi.advanceTimersByTime(25_000);
    second.socket.close();

    expect(startsOn()).toBe("proxy");
  });

  it("never waits longer than four times the setting for an answer", () => {
    const { Native, Proxied, connect } = setup();
    const first = connect();
    Native.created[0]?.open();
    first.socket.send("connect");
    vi.advanceTimersByTime(20_000);
    const second = connect();
    Proxied.created[0]?.open();
    second.socket.send("connect");
    vi.advanceTimersByTime(40_000);
    const third = connect();
    Native.created[1]?.open();
    third.socket.send("connect");
    vi.advanceTimersByTime(80_000);
    expect(third.events).toEqual(["open", "close:4000"]);
    const fourth = connect();
    Proxied.created[1]?.open();
    fourth.socket.send("connect");
    vi.advanceTimersByTime(80_000);

    expect(fourth.events).toEqual(["open", "close:4000"]);
  });

  it("cuts a quiet proxy as well when the direct path was refused in the same attempt", () => {
    const { Native, Proxied, connect } = setup();
    const { socket, events } = connect();
    Native.created[0]?.drop();
    Proxied.created[0]?.open();
    socket.send("connect");
    vi.advanceTimersByTime(20_000);

    expect(events).toEqual(["open", "close:4000"]);
  });

  it("takes a quiet connection that the caller gave up on for a quiet one", () => {
    const { Native, Proxied, connect, startsOn } = setup();
    const first = connect();
    Native.created[0]?.open();
    first.socket.send("connect");
    vi.advanceTimersByTime(20_000);
    const second = connect();
    Proxied.created[0]?.open();
    second.socket.send("connect");
    vi.advanceTimersByTime(40_000);
    const third = connect();
    Native.created[1]?.open();
    third.socket.send("connect");
    vi.advanceTimersByTime(60_000);
    expect(third.events).toEqual(["open"]);
    third.socket.close();

    expect(startsOn()).toBe("proxy");
  });
});
