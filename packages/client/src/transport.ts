import { createFallbackWebSocketClass } from "./fallback-socket";
import { createProxiedWebSocketClass, type ProxiedWebSocketDeps } from "./proxied-websocket";

export type Transport = "native" | "proxy";

export function readTransportOverride(search: string): Transport | null {
  const value = new URLSearchParams(search).get("transport");
  return value === "native" || value === "proxy" ? value : null;
}

export interface ConvexWebSocketOptions {
  proxyUrl?: string;
  search?: string;
  openTimeoutMs?: number;
  firstFrameTimeoutMs?: number;
  retryNativeAfterMs?: number;
  nativeWebSocket?: typeof WebSocket;
  proxiedDeps?: ProxiedWebSocketDeps;
}

export function createConvexWebSocket(
  options: ConvexWebSocketOptions,
): typeof WebSocket | undefined {
  if (!options.proxyUrl) return undefined;
  new URL(options.proxyUrl);
  const proxied = createProxiedWebSocketClass(options.proxyUrl, options.proxiedDeps);
  const native = options.nativeWebSocket ?? globalThis.WebSocket;
  if (!(options.proxiedDeps?.EventSourceCtor ?? globalThis.EventSource)) return native;
  const override = readTransportOverride(options.search ?? defaultSearch());
  if (override === "proxy" || !native) return proxied;
  if (override === "native") return native;
  return createFallbackWebSocketClass({
    native,
    proxied,
    openTimeoutMs: options.openTimeoutMs,
    firstFrameTimeoutMs: options.firstFrameTimeoutMs,
    retryNativeAfterMs: options.retryNativeAfterMs,
  });
}

function defaultSearch(): string {
  return typeof location !== "undefined" ? location.search : "";
}
