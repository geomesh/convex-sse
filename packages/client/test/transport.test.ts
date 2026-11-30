import { describe, expect, it } from "vitest";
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
    expect(() => createConvexWebSocket({ ...options, proxyUrl: "ws-proxy.example" })).toThrow();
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
