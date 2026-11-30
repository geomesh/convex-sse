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
  connectTimeoutMs?: number;
  firstFrameTimeoutMs?: number;
  retryNativeAfterMs?: number;
  nativeWebSocket?: typeof WebSocket;
  proxiedDeps?: ProxiedWebSocketDeps;
}

export function createConvexWebSocket(
  options: ConvexWebSocketOptions,
): typeof WebSocket | undefined {
  if (!options.proxyUrl) return undefined;
  if (!isHttpAddress(options.proxyUrl)) {
    throw new TypeError(`proxyUrl must be an http or https address, got ${options.proxyUrl}`);
  }
  const native = options.nativeWebSocket ?? globalThis.WebSocket;
  if (!(options.proxiedDeps?.EventSourceCtor ?? globalThis.EventSource)) return native;
  const override = readTransportOverride(options.search ?? defaultSearch());
  if (override === "native" && native) return native;
  return createFallbackWebSocketClass({
    native: override === "proxy" ? undefined : native,
    proxied: createProxiedWebSocketClass(options.proxyUrl, options.proxiedDeps),
    openTimeoutMs: options.openTimeoutMs,
    connectTimeoutMs: options.connectTimeoutMs,
    firstFrameTimeoutMs: options.firstFrameTimeoutMs,
    retryNativeAfterMs: options.retryNativeAfterMs,
  });
}

function isHttpAddress(value: string): boolean {
  try {
    return /^https?:$/.test(new URL(value).protocol);
  } catch {
    return false;
  }
}

function defaultSearch(): string {
  return typeof location !== "undefined" ? location.search : "";
}
