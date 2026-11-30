type Handler = ((event: never) => void) | null;

export interface FallbackSocketOptions {
  native: typeof WebSocket;
  proxied: typeof WebSocket;
  openTimeoutMs?: number;
  firstFrameTimeoutMs?: number;
  retryNativeAfterMs?: number;
}

const DEFAULT_OPEN_TIMEOUT_MS = 3_000;
const DEFAULT_FIRST_FRAME_TIMEOUT_MS = 10_000;
const DEFAULT_RETRY_NATIVE_AFTER_MS = 5 * 60_000;
const REFUSALS_BEFORE_PROXY = 2;
const NO_FRAME_CLOSE_CODE = 4000;

const CONNECTING = 0;
const CLOSED = 3;

export function createFallbackWebSocketClass(options: FallbackSocketOptions): typeof WebSocket {
  const openTimeoutMs = options.openTimeoutMs ?? DEFAULT_OPEN_TIMEOUT_MS;
  const firstFrameTimeoutMs = options.firstFrameTimeoutMs ?? DEFAULT_FIRST_FRAME_TIMEOUT_MS;
  const retryNativeAfterMs = options.retryNativeAfterMs ?? DEFAULT_RETRY_NATIVE_AFTER_MS;
  let proxyUntil = 0;
  let refusals = 0;
  let newest: object | null = null;

  const preferProxy = (): void => {
    proxyUntil = Date.now() + retryNativeAfterMs;
    refusals = 0;
  };

  class FallbackSocket {
    static readonly CONNECTING = CONNECTING;
    static readonly OPEN = 1;
    static readonly CLOSING = 2;
    static readonly CLOSED = CLOSED;
    readonly CONNECTING = CONNECTING;
    readonly OPEN = 1;
    readonly CLOSING = 2;
    readonly CLOSED = CLOSED;

    readonly url: string;
    onopen: Handler = null;
    onmessage: Handler = null;
    onclose: Handler = null;
    onerror: Handler = null;

    private active: WebSocket | null = null;
    private native: WebSocket | null = null;
    private proxy: WebSocket | null = null;
    private failed = false;
    private proxyFailed = false;
    private spoke = false;
    private closedByCaller = false;
    private openTimer: ReturnType<typeof setTimeout> | null = null;
    private firstFrameTimer: ReturnType<typeof setTimeout> | null = null;

    constructor(url: string | URL) {
      this.url = url.toString();
      newest = this;
      if (Date.now() < proxyUntil) this.startProxy(false);
      else this.startNative();
    }

    get readyState(): number {
      if (this.active) return this.active.readyState;
      return this.failed ? CLOSED : CONNECTING;
    }

    send(data: Parameters<WebSocket["send"]>[0]): void {
      if (!this.active) throw new Error("socket is not open");
      this.active.send(data);
      const awaitsFirstFrame = this.active === this.native && !this.spoke;
      if (awaitsFirstFrame && this.firstFrameTimer === null) this.awaitFirstFrame();
    }

    close(code?: number, reason?: string): void {
      this.closedByCaller = true;
      this.clearTimers();
      if (this.active) {
        this.active.close(code, reason);
        return;
      }
      this.abandon(this.native);
      this.abandon(this.proxy);
      this.fail({ type: "close", code: code ?? 1000, reason: reason ?? "", wasClean: true });
    }

    private startNative(): void {
      let socket: WebSocket;
      try {
        socket = new options.native(this.url);
      } catch {
        this.startProxy(false);
        return;
      }
      this.native = socket;
      this.openTimer = setTimeout(() => {
        if (this.superseded) this.giveUp();
        else this.startProxy(true);
      }, openTimeoutMs);
      socket.onopen = (event) => {
        if (!this.superseded) refusals = 0;
        this.adopt(socket, event);
      };
      socket.onclose = () => {
        this.native = null;
        if (this.superseded) {
          if (!this.proxy) this.giveUp();
          return;
        }
        if (++refusals >= REFUSALS_BEFORE_PROXY) preferProxy();
        if (this.proxy) return;
        this.clearTimers();
        if (this.proxyFailed) this.fail({ type: "close", code: 1006, reason: "", wasClean: false });
        else this.startProxy(false);
      };
    }

    private startProxy(preferOnceOpen: boolean): void {
      this.openTimer = null;
      let socket: WebSocket;
      try {
        socket = new options.proxied(this.url);
      } catch (error) {
        // Convex only reconnects after a close event, and assigns its handlers after construction.
        queueMicrotask(() =>
          this.proxyUnreachable({ type: "close", code: 1006, reason: String(error) }),
        );
        return;
      }
      this.proxy = socket;
      socket.onopen = (event) => {
        if (preferOnceOpen && !this.superseded) preferProxy();
        this.adopt(socket, event);
      };
      socket.onclose = (event) => {
        this.proxy = null;
        this.proxyUnreachable(event);
      };
    }

    private proxyUnreachable(closeEvent: unknown): void {
      // An unreachable proxy must not keep a recovered network away from the direct path.
      if (!this.superseded) proxyUntil = 0;
      this.proxyFailed = true;
      if (this.native || this.failed) return;
      this.fail(closeEvent);
    }

    private adopt(winner: WebSocket, openEvent: unknown): void {
      this.clearTimers();
      this.abandon(winner === this.native ? this.proxy : this.native);
      this.active = winner;
      winner.onmessage = (event) => {
        this.spoke = true;
        this.clearFirstFrameTimer();
        this.emit(this.onmessage, event);
      };
      winner.onerror = (event) => this.emit(this.onerror, event);
      winner.onclose = (event) => {
        this.clearTimers();
        this.emit(this.onclose, event);
      };
      this.emit(this.onopen, openEvent);
    }

    // A connection that opens and then carries nothing back is as blocked as one that never opens.
    private awaitFirstFrame(): void {
      this.firstFrameTimer = setTimeout(() => {
        if (!this.superseded) preferProxy();
        this.active?.close(NO_FRAME_CLOSE_CODE, "no response on the direct connection");
      }, firstFrameTimeoutMs);
    }

    // Convex drops a connecting socket without closing it and opens the next one right away.
    private get superseded(): boolean {
      return newest !== this;
    }

    private giveUp(): void {
      this.closedByCaller = true;
      this.abandon(this.native);
      this.abandon(this.proxy);
      this.fail({ type: "close", code: 1006, reason: "", wasClean: false });
    }

    private abandon(socket: WebSocket | null): void {
      if (!socket) return;
      socket.onopen = socket.onmessage = socket.onerror = socket.onclose = null;
      try {
        socket.close();
      } catch {}
      if (socket === this.native) this.native = null;
      else this.proxy = null;
    }

    private fail(closeEvent: unknown): void {
      this.failed = true;
      this.clearTimers();
      if (!this.closedByCaller) this.emit(this.onerror, { type: "error" });
      this.emit(this.onclose, closeEvent);
    }

    private emit(handler: Handler, event: unknown): void {
      handler?.call(this, event as never);
    }

    private clearTimers(): void {
      if (this.openTimer !== null) clearTimeout(this.openTimer);
      this.openTimer = null;
      this.clearFirstFrameTimer();
    }

    private clearFirstFrameTimer(): void {
      if (this.firstFrameTimer !== null) clearTimeout(this.firstFrameTimer);
      this.firstFrameTimer = null;
    }
  }

  return FallbackSocket as unknown as typeof WebSocket;
}
