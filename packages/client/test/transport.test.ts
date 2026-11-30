import type { ServerEvent } from "@geomesh/convex-sse-protocol";
import { describe, expect, it, vi } from "vitest";
import { createConvexWebSocket, readTransportOverride } from "../src/transport";

function setup() {
  const opened: string[] = [];
  const Native = class {
    close(): void {}
    constructor() {
      opened.push("native");
    }
  } as unknown as typeof WebSocket;
  const EventSourceCtor = class {
    close(): void {}
    constructor() {
      opened.push("proxy");
    }
  } as unknown as typeof EventSource;
  const options = {
    proxyUrl: "https://proxy.example",
    nativeWebSocket: Native,
    proxiedDeps: { EventSourceCtor },
  };
  return { opened, Native, options };
}

describe("readTransportOverride", () => {
  it("reads ?transport=proxy", () => {
    expect(readTransportOverride("?transport=proxy")).toBe("proxy");
  });
  it("ignores unknown values", () => {
    expect(readTransportOverride("?transport=carrier-pigeon")).toBeNull();
  });
});

describe("createConvexWebSocket", () => {
  it("leaves Convex on its own WebSocket when no proxy is configured", () => {
    const { options } = setup();
    expect(createConvexWebSocket({ ...options, proxyUrl: undefined })).toBe(undefined);
  });

  it("rejects a proxy address that is not a URL", () => {
    const { options } = setup();
    expect(() => createConvexWebSocket({ ...options, proxyUrl: "ws-proxy.example" })).toThrow(
      "http or https",
    );
    expect(() => createConvexWebSocket({ ...options, proxyUrl: "mailto:proxy@example" })).toThrow();
  });

  it("reports a proxy that cannot be started as a failed connection, also when forced", async () => {
    const { options } = setup();
    const EventSourceCtor = class {
      constructor() {
        throw new Error("blocked");
      }
    } as unknown as typeof EventSource;
    const Socket = createConvexWebSocket({
      ...options,
      proxiedDeps: { EventSourceCtor },
      search: "?transport=proxy",
    });
    if (!Socket) throw new Error("expected a constructor");
    const socket = new Socket("wss://backend/sync");
    const events: string[] = [];
    socket.onclose = () => events.push("close");
    await Promise.resolve();

    expect(events).toEqual(["close"]);
  });

  it("rests a proxy that answered and then cannot send", async () => {
    vi.useFakeTimers();
    const streams: { onmessage: ((event: { data: string }) => void) | null }[] = [];
    const EventSourceCtor = class {
      onmessage: ((event: { data: string }) => void) | null = null;
      constructor() {
        streams.push(this);
      }
      close(): void {}
    } as unknown as typeof EventSource;
    const deliver = (event: ServerEvent) =>
      streams[0]?.onmessage?.({ data: JSON.stringify(event) });
    const { opened, options } = setup();
    let posts = 0;
    const Socket = createConvexWebSocket({
      ...options,
      search: "",
      proxiedDeps: {
        EventSourceCtor,
        fetch: (async () => ({ ok: posts++ === 0, status: 503 })) as unknown as typeof fetch,
      },
    });
    if (!Socket) throw new Error("expected a constructor");
    const socket = new Socket("wss://backend/sync");
    const events: string[] = [];
    socket.onopen = () => events.push("open");
    socket.onclose = (event) => events.push(`close:${event.code}`);
    vi.advanceTimersByTime(3_000);
    deliver({ type: "open", secret: "secret" });
    deliver({ type: "up_open" });
    deliver({ type: "msg", data: '{"type":"Ping"}' });
    socket.send('{"type":"Connect"}');
    await vi.advanceTimersByTimeAsync(0);
    deliver({ type: "msg", data: '{"type":"Transition"}' });
    socket.send('{"type":"Mutation"}');
    await vi.advanceTimersByTimeAsync(0);
    expect(events).toEqual(["open", "close:1006"]);

    new Socket("wss://backend/sync");
    vi.advanceTimersByTime(3_000);
    vi.useRealTimers();

    expect(opened).toEqual(["native", "native"]);
    expect(streams).toHaveLength(1);
  });

  it("stays direct in a browser without EventSource", () => {
    const { Native, options } = setup();
    expect(createConvexWebSocket({ ...options, proxiedDeps: {}, search: "" })).toBe(Native);
  });

  it("returns the direct constructor for ?transport=native", () => {
    const { Native, options } = setup();
    expect(createConvexWebSocket({ ...options, search: "?transport=native" })).toBe(Native);
  });

  it("starts with the direct connection by default", () => {
    const { opened, options } = setup();
    const Socket = createConvexWebSocket({ ...options, search: "" });
    if (!Socket) throw new Error("expected a constructor");
    new Socket("wss://backend/sync").close();

    expect(opened).toEqual(["native"]);
  });

  it("goes straight to the proxy for ?transport=proxy", () => {
    const { opened, options } = setup();
    const Socket = createConvexWebSocket({ ...options, search: "?transport=proxy" });
    if (!Socket) throw new Error("expected a constructor");
    new Socket("wss://backend/sync").close();

    expect(opened).toEqual(["proxy"]);
  });
});
