type Handler = ((event: never) => void) | null;

export interface FallbackSocketOptions {
  native: typeof WebSocket;
  proxied: typeof WebSocket;
  openTimeoutMs?: number;
  retryNativeAfterMs?: number;
}

const DEFAULT_OPEN_TIMEOUT_MS = 3_000;
const DEFAULT_RETRY_NATIVE_AFTER_MS = 5 * 60_000;
const SILENT_NATIVE_SOCKETS_BEFORE_PROXY = 2;

export function createFallbackWebSocketClass(options: FallbackSocketOptions): typeof WebSocket {
  const openTimeoutMs = options.openTimeoutMs ?? DEFAULT_OPEN_TIMEOUT_MS;
  const retryNativeAfterMs = options.retryNativeAfterMs ?? DEFAULT_RETRY_NATIVE_AFTER_MS;
  let proxyUntil = 0;
  let silentNativeSockets = 0;

  const preferProxy = (): void => {
    proxyUntil = Date.now() + retryNativeAfterMs;
    silentNativeSockets = 0;
  };

  class FallbackSocket {
    static readonly CONNECTING = 0;
    static readonly OPEN = 1;
    static readonly CLOSING = 2;
    static readonly CLOSED = 3;
    readonly CONNECTING = 0;
    readonly OPEN = 1;
    readonly CLOSING = 2;
    readonly CLOSED = 3;

    readonly url: string;
    onopen: Handler = null;
    onmessage: Handler = null;
    onclose: Handler = null;
    onerror: Handler = null;

    private inner: WebSocket | null = null;
    private closedByCaller = false;
    private openTimer: ReturnType<typeof setTimeout> | null = null;

    constructor(url: string | URL) {
      this.url = url.toString();
      if (Date.now() < proxyUntil) this.connectThroughProxy();
      else this.connectNatively();
    }

    get readyState(): number {
      return this.inner?.readyState ?? this.CONNECTING;
    }

    send(data: Parameters<WebSocket["send"]>[0]): void {
      if (!this.inner) throw new Error("socket is not open");
      this.inner.send(data);
    }

    close(code?: number, reason?: string): void {
      this.closedByCaller = true;
      this.clearOpenTimer();
      this.inner?.close(code, reason);
    }

    private connectNatively(): void {
      let socket: WebSocket;
      try {
        socket = new options.native(this.url);
      } catch {
        preferProxy();
        this.connectThroughProxy();
        return;
      }
      this.inner = socket;
      let opened = false;
      let spoke = false;

      const fallBack = (): void => {
        this.clearOpenTimer();
        socket.onopen = socket.onmessage = socket.onerror = socket.onclose = null;
        try {
          socket.close();
        } catch {}
        preferProxy();
        this.connectThroughProxy();
      };

      this.openTimer = setTimeout(fallBack, openTimeoutMs);
      socket.onopen = (event) => {
        opened = true;
        this.clearOpenTimer();
        this.emit(this.onopen, event);
      };
      socket.onmessage = (event) => {
        spoke = true;
        silentNativeSockets = 0;
        this.emit(this.onmessage, event);
      };
      socket.onerror = (event) => {
        if (opened || this.closedByCaller) this.emit(this.onerror, event);
      };
      socket.onclose = (event) => {
        if (!opened && !this.closedByCaller) {
          fallBack();
          return;
        }
        this.clearOpenTimer();
        // A socket that opens and then never carries a frame is as blocked as one that never opens.
        const silent = opened && !spoke && !this.closedByCaller;
        if (silent && ++silentNativeSockets >= SILENT_NATIVE_SOCKETS_BEFORE_PROXY) {
          preferProxy();
        }
        this.emit(this.onclose, event);
      };
    }

    private connectThroughProxy(): void {
      const socket = new options.proxied(this.url);
      this.inner = socket;
      let opened = false;
      socket.onopen = (event) => {
        opened = true;
        this.emit(this.onopen, event);
      };
      socket.onmessage = (event) => this.emit(this.onmessage, event);
      socket.onerror = (event) => this.emit(this.onerror, event);
      socket.onclose = (event) => {
        // An unreachable proxy must not keep a recovered network away from the direct path.
        if (!opened && !this.closedByCaller) proxyUntil = 0;
        this.emit(this.onclose, event);
      };
      if (this.closedByCaller) socket.close();
    }

    private emit(handler: Handler, event: unknown): void {
      handler?.call(this, event as never);
    }

    private clearOpenTimer(): void {
      if (this.openTimer !== null) {
        clearTimeout(this.openTimer);
        this.openTimer = null;
      }
    }
  }

  return FallbackSocket as unknown as typeof WebSocket;
}
