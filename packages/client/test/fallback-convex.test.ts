import { BaseConvexClient } from "convex/browser";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createFallbackWebSocketClass } from "../src/fallback-socket";
import { FakeSocket, setup } from "./fakes";

beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
});

describe("driven by Convex clients", () => {
  const convexClient = (Socket: typeof WebSocket) =>
    new BaseConvexClient("https://app.convex.geomesh.de", () => {}, {
      webSocketConstructor: Socket,
      unsavedChangesWarning: false,
    });

  it("moves a direct connection that opens and then stalls to the proxy", async () => {
    const { Native, Proxied, Socket } = setup();
    const client = convexClient(Socket);
    await vi.advanceTimersByTimeAsync(10);
    Native.created[0]?.open();
    await vi.advanceTimersByTimeAsync(40_000);

    expect(Native.created).toHaveLength(1);
    expect(Proxied.created.length).toBeGreaterThan(0);
    Proxied.created.at(-1)?.open();
    expect(Proxied.created.at(-1)?.sent.length).toBeGreaterThan(0);
    const closed = client.close();
    await vi.advanceTimersByTimeAsync(1_000);
    await closed;
  });

  it("serves two clients that share one class", async () => {
    const { Native, Proxied, Socket } = setup();
    const first = convexClient(Socket);
    const second = convexClient(Socket);
    await vi.advanceTimersByTimeAsync(3_500);
    Native.created[0]?.open();
    Proxied.created[1]?.open();

    expect(Native.created[0]?.sent.length).toBeGreaterThan(0);
    expect(Proxied.created[1]?.sent.length).toBeGreaterThan(0);
    expect(Native.created[0]?.closeCodes).toHaveLength(0);
    const closed = Promise.all([first.close(), second.close()]);
    await vi.advanceTimersByTimeAsync(1_000);
    await closed;
  });

  it("gets through on a slow direct path when the faster proxy cannot send", async () => {
    class SlowNative extends FakeSocket {
      static override created: FakeSocket[] = [];
      constructor(url: string) {
        super(url);
        setTimeout(() => this.readyState === 0 && this.open(), 4_500);
      }
    }
    class DeafProxy extends FakeSocket {
      static override created: FakeSocket[] = [];
      constructor(url: string) {
        super(url);
        setTimeout(() => this.readyState === 0 && this.open(), 100);
      }
      override send(): void {
        setTimeout(() => this.readyState === 1 && this.drop(), 10);
      }
    }
    const client = convexClient(
      createFallbackWebSocketClass({
        native: SlowNative as unknown as typeof WebSocket,
        proxied: DeafProxy as unknown as typeof WebSocket,
      }),
    );
    await vi.advanceTimersByTimeAsync(15_000);

    expect(DeafProxy.created).toHaveLength(1);
    expect(SlowNative.created.at(-1)?.sent.length).toBeGreaterThan(0);
    const closed = client.close();
    await vi.advanceTimersByTimeAsync(1_000);
    await closed;
  });

  it("finishes closing a client whose connection never opened", async () => {
    const { Proxied, Socket } = setup();
    const client = convexClient(Socket);
    await vi.advanceTimersByTimeAsync(3_500);
    const closed = client.close();
    Proxied.created[0]?.drop();
    await vi.advanceTimersByTimeAsync(30_000);

    await closed;
  });
});
