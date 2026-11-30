import { createFallbackWebSocketClass } from "../src/fallback-socket";

export class FakeSocket {
  static created: FakeSocket[] = [];
  onopen: ((event: unknown) => void) | null = null;
  onmessage: ((event: unknown) => void) | null = null;
  onerror: ((event: unknown) => void) | null = null;
  onclose: ((event: unknown) => void) | null = null;
  readyState = 0;
  sent: unknown[] = [];
  closeCodes: (number | undefined)[] = [];

  constructor(readonly url: string) {
    (this.constructor as typeof FakeSocket).created.push(this);
  }
  open(): void {
    this.readyState = 1;
    this.onopen?.({ type: "open" });
  }
  message(data: string): void {
    this.onmessage?.({ type: "message", data });
  }
  drop(sendFailed = false): void {
    this.readyState = 3;
    this.onerror?.({ type: "error" });
    this.onclose?.({ type: "close", code: 1006, sendFailed });
  }
  send(data: unknown): void {
    this.sent.push(data);
  }
  close(code?: number): void {
    this.closeCodes.push(code);
    this.readyState = 2;
    setTimeout(() => {
      this.readyState = 3;
      this.onclose?.({ type: "close", code: code ?? 1000 });
    }, 0);
  }
}

export function setup() {
  class Native extends FakeSocket {
    static override created: FakeSocket[] = [];
  }
  class Proxied extends FakeSocket {
    static override created: FakeSocket[] = [];
  }
  const Socket = createFallbackWebSocketClass({
    native: Native as unknown as typeof WebSocket,
    proxied: Proxied as unknown as typeof WebSocket,
    openTimeoutMs: 3_000,
    connectTimeoutMs: 30_000,
    firstFrameTimeoutMs: 20_000,
    retryNativeAfterMs: 300_000,
  });
  const connect = () => {
    const socket = new Socket("wss://backend/sync");
    const events: string[] = [];
    socket.onopen = () => events.push("open");
    socket.onmessage = (event) => events.push(`message:${event.data}`);
    socket.onerror = () => events.push("error");
    socket.onclose = (event) => events.push(`close:${event.code}`);
    return { socket, events };
  };
  const startsOn = () => {
    const before = { native: Native.created.length, proxy: Proxied.created.length };
    const { socket } = connect();
    const path = Native.created.length > before.native ? "native" : "proxy";
    socket.close();
    return path;
  };
  return { Native, Proxied, Socket, connect, startsOn };
}
