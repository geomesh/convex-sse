import { describe, expect, it } from "vitest";
import { createConvexWebSocket, readTransportOverride } from "../src/transport";

const Native = class {} as unknown as typeof WebSocket;
const base = { proxyUrl: "https://proxy.example", nativeWebSocket: Native };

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
    expect(createConvexWebSocket({ nativeWebSocket: Native, search: "?transport=proxy" })).toBe(
      undefined,
    );
  });

  it("returns the direct constructor for ?transport=native", () => {
    expect(createConvexWebSocket({ ...base, search: "?transport=native" })).toBe(Native);
  });

  it("returns a constructor of its own otherwise", () => {
    const fallback = createConvexWebSocket({ ...base, search: "" });
    const forced = createConvexWebSocket({ ...base, search: "?transport=proxy" });
    expect(fallback).not.toBe(Native);
    expect(forced).not.toBe(Native);
    expect(forced).not.toBe(fallback);
  });
});
