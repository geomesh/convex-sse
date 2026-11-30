import { createPathMemory } from "./path-memory";

type Handler = ((event: never) => void) | null;

export interface FallbackSocketOptions {
  native?: typeof WebSocket;
  proxied: typeof WebSocket;
  openTimeoutMs?: number;
  connectTimeoutMs?: number;
  firstFrameTimeoutMs?: number;
  retryNativeAfterMs?: number;
}

const DEFAULT_OPEN_TIMEOUT_MS = 3_000;
const DEFAULT_CONNECT_TIMEOUT_MS = 30_000;
const DEFAULT_FIRST_FRAME_TIMEOUT_MS = 20_000;
const DEFAULT_RETRY_NATIVE_AFTER_MS = 5 * 60_000;
const NO_FRAME_CLOSE_CODE = 4000;
const LATE_RACE_EXTRA_WAIT = 3;

const CONNECTING = 0;
const CLOSING = 2;
const CLOSED = 3;

// The backend pings every connection unasked, which says nothing about whether it hears this side.
const KEEP_ALIVE = /^\s*\{\s*"type"\s*:\s*"Ping"\s*\}\s*$/;
const isKeepAlive = (event: unknown): boolean => {
  const data = (event as { data?: unknown }).data;
  return typeof data === "string" && data.length < 64 && KEEP_ALIVE.test(data);
};

// Any code but 1006 came in a close frame, so the backend was reached.
const isCloseFrame = (event: unknown): boolean => {
  const code = (event as { code?: unknown }).code;
  return typeof code === "number" && code !== 1006;
};

const sendFailed = (event: unknown): boolean =>
  (event as { sendFailed?: unknown }).sendFailed === true;

const abnormalClose = () => ({ type: "close", code: 1006, reason: "", wasClean: false });

export function createFallbackWebSocketClass(options: FallbackSocketOptions): typeof WebSocket {
  const openTimeoutMs = options.openTimeoutMs ?? DEFAULT_OPEN_TIMEOUT_MS;
  const connectTimeoutMs = options.connectTimeoutMs ?? DEFAULT_CONNECT_TIMEOUT_MS;
  const firstFrameTimeoutMs = options.firstFrameTimeoutMs ?? DEFAULT_FIRST_FRAME_TIMEOUT_MS;
  const memory = createPathMemory(options.retryNativeAfterMs ?? DEFAULT_RETRY_NATIVE_AFTER_MS);

  class FallbackSocket {
    static readonly CONNECTING = CONNECTING;
    static readonly OPEN = 1;
    static readonly CLOSING = CLOSING;
    static readonly CLOSED = CLOSED;
    readonly CONNECTING = CONNECTING;
    readonly OPEN = 1;
    readonly CLOSING = CLOSING;
    readonly CLOSED = CLOSED;

    readonly url: string;
    onopen: Handler = null;
    onmessage: Handler = null;
    onclose: Handler = null;
    onerror: Handler = null;

    private native: WebSocket | null = null;
    private proxy: WebSocket | null = null;
    private active: WebSocket | null = null;
    private activeIsProxy = false;
    private stateWithoutActive: number = CONNECTING;
    private proxyTried = false;
    private nativeFailed = false;
    private proxyOutranNative = false;
    private answered = false;
    private closeRequested = false;
    private openTimer: ReturnType<typeof setTimeout> | null = null;
    private connectTimer: ReturnType<typeof setTimeout> | null = null;
    private firstFrameTimer: ReturnType<typeof setTimeout> | null = null;

    constructor(url: string | URL) {
      this.url = url.toString();
      this.connectTimer = setTimeout(() => this.nothingOpened(), connectTimeoutMs);
      if (options.native && !memory.proxyPreferred()) this.startNative(options.native);
      else this.startProxy();
    }

    get readyState(): number {
      return this.active ? this.active.readyState : this.stateWithoutActive;
    }

    send(data: Parameters<WebSocket["send"]>[0]): void {
      if (!this.active) throw new Error("socket is not open");
      this.active.send(data);
      if (this.answered || this.closeRequested || this.firstFrameTimer !== null) return;
      if (this.hasUntriedPath()) {
        this.firstFrameTimer = setTimeout(() => this.nothingAnswered(), firstFrameTimeoutMs);
      }
    }

    close(code?: number, reason?: string): void {
      if (this.closeRequested || (!this.active && this.stateWithoutActive !== CONNECTING)) return;
      this.closeRequested = true;
      this.clearTimers();
      if (this.active) {
        this.active.close(code, reason);
        return;
      }
      this.dropCandidates();
      this.stateWithoutActive = CLOSING;
      queueMicrotask(() => this.end(abnormalClose()));
    }

    private startNative(Native: typeof WebSocket): void {
      let socket: WebSocket;
      try {
        socket = new Native(this.url);
      } catch {
        this.nativeFailed = true;
        memory.nativeEndedSilent();
        this.startProxy();
        return;
      }
      this.native = socket;
      const raceProxy = () => {
        this.proxyOutranNative = true;
        this.startProxy();
      };
      this.openTimer = setTimeout(() => {
        if (!memory.proxyRacesLate()) raceProxy();
        else this.openTimer = setTimeout(raceProxy, openTimeoutMs * LATE_RACE_EXTRA_WAIT);
      }, openTimeoutMs);
      socket.onopen = (event) => this.adopt(socket, event);
      socket.onclose = () => {
        this.native = null;
        this.nativeFailed = true;
        memory.nativeEndedSilent();
        if (this.proxy) return;
        if (this.proxyTried) this.fail();
        else this.startProxy();
      };
    }

    private startProxy(): void {
      this.clearOpenTimer();
      this.proxyTried = true;
      let socket: WebSocket;
      try {
        socket = new options.proxied(this.url);
      } catch {
        // Convex assigns its handlers after construction, so the failure has to arrive later.
        queueMicrotask(() => this.proxyUnreachable());
        return;
      }
      this.proxy = socket;
      socket.onopen = (event) => this.adopt(socket, event);
      socket.onclose = () => {
        this.proxy = null;
        this.proxyUnreachable();
      };
    }

    private proxyUnreachable(): void {
      memory.proxyFailed(false);
      if (!this.native) this.fail();
    }

    private adopt(winner: WebSocket, openEvent: unknown): void {
      this.activeIsProxy = winner === this.proxy;
      this.proxyOutranNative &&= this.activeIsProxy;
      if (this.activeIsProxy) this.proxy = null;
      else this.native = null;
      this.dropCandidates();
      this.clearTimers();
      this.active = winner;
      winner.onopen = null;
      winner.onmessage = (event) => {
        if (!this.answered && !isKeepAlive(event)) this.firstAnswer();
        this.emit(this.onmessage, event);
      };
      winner.onerror = (event) => this.emit(this.onerror, event);
      winner.onclose = (event) => {
        if (this.active !== winner) return;
        if (!this.closeRequested) this.activePathEnded(event);
        this.active = null;
        this.end(event);
      };
      this.emit(this.onopen, openEvent);
    }

    private firstAnswer(): void {
      this.answered = true;
      this.clearFirstFrameTimer();
      if (this.activeIsProxy) memory.proxyAnswered(this.proxyOutranNative);
      else memory.nativeAnswered();
    }

    private activePathEnded(closeEvent: unknown): void {
      if (this.activeIsProxy) {
        const reachedBackend = this.answered || isCloseFrame(closeEvent);
        if (sendFailed(closeEvent) || !reachedBackend) memory.proxyFailed(this.proxyOutranNative);
        else if (!isCloseFrame(closeEvent)) memory.proxyDropped();
      } else if (!this.answered) {
        if (isCloseFrame(closeEvent)) memory.nativeAnswered();
        else memory.nativeEndedSilent();
      }
    }

    private hasUntriedPath(): boolean {
      return !this.activeIsProxy || (options.native !== undefined && !this.nativeFailed);
    }

    // A connection that opens and then carries nothing back is as blocked as one that never opens.
    private nothingAnswered(): void {
      const silent = this.active;
      if (!silent) return;
      const proxyRestMs = this.activeIsProxy ? 0 : memory.proxyRestMs();
      if (proxyRestMs > 0) {
        this.firstFrameTimer = setTimeout(() => this.nothingAnswered(), proxyRestMs);
        return;
      }
      if (this.activeIsProxy) memory.proxyFailed(this.proxyOutranNative);
      else memory.nativeWentQuiet();
      this.active = null;
      silent.onopen = silent.onmessage = silent.onerror = silent.onclose = null;
      try {
        silent.close(NO_FRAME_CLOSE_CODE, "no response from the backend");
      } catch {}
      // A blocked connection may never finish its closing handshake, so Convex is told right away.
      this.end({
        type: "close",
        code: NO_FRAME_CLOSE_CODE,
        reason: "no response from the backend",
        wasClean: false,
      });
    }

    private nothingOpened(): void {
      this.connectTimer = null;
      if (this.native) memory.nativeEndedSilent();
      if (this.proxy) memory.proxyFailed(false);
      this.dropCandidates();
      this.fail();
    }

    private dropCandidates(): void {
      for (const socket of [this.native, this.proxy]) {
        if (!socket) continue;
        socket.onopen = socket.onmessage = socket.onerror = socket.onclose = null;
        try {
          socket.close();
        } catch {}
      }
      this.native = this.proxy = null;
    }

    private fail(): void {
      if (this.active || this.stateWithoutActive !== CONNECTING) return;
      this.stateWithoutActive = CLOSED;
      this.emit(this.onerror, { type: "error" });
      this.end(abnormalClose());
    }

    private end(closeEvent: unknown): void {
      this.clearTimers();
      this.stateWithoutActive = CLOSED;
      this.emit(this.onclose, closeEvent);
    }

    private emit(handler: Handler, event: unknown): void {
      handler?.call(this, event as never);
    }

    private clearTimers(): void {
      this.clearOpenTimer();
      this.clearFirstFrameTimer();
      if (this.connectTimer !== null) clearTimeout(this.connectTimer);
      this.connectTimer = null;
    }

    private clearOpenTimer(): void {
      if (this.openTimer !== null) clearTimeout(this.openTimer);
      this.openTimer = null;
    }

    private clearFirstFrameTimer(): void {
      if (this.firstFrameTimer !== null) clearTimeout(this.firstFrameTimer);
      this.firstFrameTimer = null;
    }
  }

  return FallbackSocket as unknown as typeof WebSocket;
}
