import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { setup } from "./fakes";

beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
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
    vi.advanceTimersByTime(20_001);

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

  it("stays direct when the backend itself closes connections before answering", () => {
    const { Native, connect, startsOn } = setup();
    for (const attempt of [0, 1]) {
      const { socket } = connect();
      Native.created[attempt]?.open();
      socket.send("connect");
      Native.created[attempt]?.close(1011);
    }
    vi.advanceTimersByTime(1);

    expect(startsOn()).toBe("native");
  });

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

  it("leaves a slow direct connection alone after the proxy just failed", () => {
    const { Native, Proxied, connect } = setup();
    const first = connect();
    vi.advanceTimersByTime(3_000);
    Proxied.created[0]?.open();
    first.socket.send("connect");
    Proxied.created[0]?.drop();
    expect(first.events).toEqual(["open", "error", "close:1006"]);

    const second = connect();
    vi.advanceTimersByTime(4_500);
    expect(Proxied.created).toHaveLength(1);
    Native.created[1]?.open();

    expect(second.events).toEqual(["open"]);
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

  it("is the direct one again when the preferred proxy opens and stays quiet", () => {
    const { Native, Proxied, connect, startsOn } = setup();
    connect();
    Native.created[0]?.drop();
    connect();
    Native.created[1]?.drop();
    const viaProxy = connect();
    Proxied.created.at(-1)?.open();
    viaProxy.socket.send("connect");
    vi.advanceTimersByTime(20_000);

    expect(viaProxy.events).toEqual(["open", "close:4000"]);
    expect(startsOn()).toBe("native");
  });

  it("is the direct one again when the preferred proxy never opens", () => {
    const { Native, connect, startsOn } = setup();
    connect();
    Native.created[0]?.drop();
    connect();
    Native.created[1]?.drop();
    const viaProxy = connect();
    vi.advanceTimersByTime(30_000);

    expect(viaProxy.events).toEqual(["error", "close:1006"]);
    expect(startsOn()).toBe("native");
  });

  it("can prefer the proxy again once its rest is over", () => {
    const { Native, Proxied, connect, startsOn } = setup();
    connect();
    Native.created[0]?.drop();
    Proxied.created[0]?.drop();
    connect();
    Native.created[1]?.drop();
    Proxied.created[1]?.drop();
    expect(startsOn()).toBe("native");
    vi.advanceTimersByTime(60_000);
    connect();
    Native.created.at(-1)?.drop();
    expect(startsOn()).toBe("native");
    connect();
    Native.created.at(-1)?.drop();

    expect(startsOn()).toBe("proxy");
  });

  it("is the direct one again once a proxy connection that had answered breaks", () => {
    const { Proxied, connect, startsOn } = setup();
    const { socket } = connect();
    vi.advanceTimersByTime(3_000);
    Proxied.created[0]?.open();
    socket.send("connect");
    Proxied.created[0]?.message("first");
    expect(startsOn()).toBe("proxy");
    Proxied.created[0]?.drop();

    expect(startsOn()).toBe("native");
  });

  it("counts a path once, however often it reports that it opened", () => {
    const { Proxied, connect, startsOn } = setup();
    const { socket, events } = connect();
    vi.advanceTimersByTime(3_000);
    Proxied.created[0]?.open();
    Proxied.created[0]?.open();
    socket.send("connect");
    Proxied.created[0]?.message("first");

    expect(events).toEqual(["open", "message:first"]);
    expect(startsOn()).toBe("proxy");
  });

  it("starts a proxy that failed with the network beside a slow direct connection as usual", () => {
    const { Native, Proxied, connect } = setup();
    connect();
    Native.created[0]?.drop();
    Proxied.created[0]?.drop();
    const { events } = connect();
    vi.advanceTimersByTime(3_000);
    Proxied.created[1]?.open();

    expect(events).toEqual(["open"]);
  });

  it("starts a proxy that failed after outrunning the direct path beside it again, only later", () => {
    const { Native, Proxied, connect } = setup();
    const first = connect();
    vi.advanceTimersByTime(3_000);
    Proxied.created[0]?.open();
    first.socket.send("connect");
    Proxied.created[0]?.drop();
    const { events } = connect();
    vi.advanceTimersByTime(11_999);
    expect(Proxied.created).toHaveLength(1);
    vi.advanceTimersByTime(1);
    Proxied.created[1]?.open();

    expect(events).toEqual(["open"]);
    expect(Native.created[1]?.closeCodes).toHaveLength(1);
  });

  it("keeps a proxy out of its rest when the backend itself closed the connection", () => {
    const { Native, Proxied, connect, startsOn } = setup();
    const { socket } = connect();
    Native.created[0]?.drop();
    Proxied.created[0]?.open();
    socket.send("connect");
    Proxied.created[0]?.close(1011);
    vi.advanceTimersByTime(1);
    connect();
    Native.created[1]?.drop();

    expect(startsOn()).toBe("proxy");
  });

  it("keeps the proxy preferred when the backend closes a connection that had answered", () => {
    const { Proxied, connect, startsOn } = setup();
    const { socket } = connect();
    vi.advanceTimersByTime(3_000);
    Proxied.created[0]?.open();
    socket.send("connect");
    Proxied.created[0]?.message("first");
    Proxied.created[0]?.close(1001);
    vi.advanceTimersByTime(1);

    expect(startsOn()).toBe("proxy");
  });

  it("rests a proxy whose send failed, even after it had answered", () => {
    const { Proxied, connect } = setup();
    const { socket } = connect();
    vi.advanceTimersByTime(3_000);
    Proxied.created[0]?.open();
    socket.send("connect");
    Proxied.created[0]?.message("first");
    socket.send("mutation");
    Proxied.created[0]?.drop(true);
    connect();
    vi.advanceTimersByTime(3_000);

    expect(Proxied.created).toHaveLength(1);
  });

  it("does not hold a refusal against the direct path when the proxy had already failed", () => {
    const { Native, Proxied, connect, startsOn } = setup();
    connect();
    vi.advanceTimersByTime(3_000);
    Proxied.created[0]?.drop();
    Native.created[0]?.drop();
    vi.advanceTimersByTime(60_000);
    connect();
    Native.created.at(-1)?.drop();

    expect(startsOn()).toBe("native");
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

  it("is the proxy after a quiet direct connection even while the proxy rests", () => {
    const { Native, Proxied, connect, startsOn } = setup();
    connect();
    Native.created[0]?.drop();
    Proxied.created[0]?.drop();
    const { socket } = connect();
    Native.created[1]?.open();
    socket.send("connect");
    vi.advanceTimersByTime(20_000);

    expect(startsOn()).toBe("proxy");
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

  it("leaves the direct path a whole attempt after the proxy took two connections and failed", () => {
    const { Proxied, connect } = setup();
    const first = connect();
    vi.advanceTimersByTime(3_000);
    Proxied.created[0]?.open();
    first.socket.send("connect");
    Proxied.created[0]?.drop();
    const second = connect();
    vi.advanceTimersByTime(12_000);
    Proxied.created[1]?.open();
    second.socket.send("connect");
    Proxied.created[1]?.drop();
    const third = connect();
    vi.advanceTimersByTime(29_999);
    expect(Proxied.created).toHaveLength(2);
    vi.advanceTimersByTime(1);

    expect(third.events).toEqual(["error", "close:1006"]);
  });

  it("does not hold a late failure against a proxy that took the connection long before", () => {
    const { Proxied, connect } = setup();
    const { socket } = connect();
    vi.advanceTimersByTime(3_000);
    Proxied.created[0]?.open();
    socket.send("connect");
    Proxied.created[0]?.message("first");
    vi.advanceTimersByTime(15_000);
    Proxied.created[0]?.drop(true);
    connect();
    vi.advanceTimersByTime(3_000);

    expect(Proxied.created).toHaveLength(2);
  });

  it("holds a proxy back that took a connection only for the backend to close it at once", () => {
    const { Proxied, connect } = setup();
    const { socket } = connect();
    vi.advanceTimersByTime(3_000);
    Proxied.created[0]?.open();
    socket.send("connect");
    Proxied.created[0]?.close(1011);
    vi.advanceTimersByTime(1);
    connect();
    vi.advanceTimersByTime(3_000);

    expect(Proxied.created).toHaveLength(1);
  });

  it("does not take the proxy to have outrun a direct path that was refused meanwhile", () => {
    const { Native, Proxied, connect, startsOn } = setup();
    const { socket } = connect();
    vi.advanceTimersByTime(3_000);
    Native.created[0]?.drop();
    Proxied.created[0]?.open();
    socket.send("connect");
    Proxied.created[0]?.message("first");

    expect(startsOn()).toBe("native");
  });
});
