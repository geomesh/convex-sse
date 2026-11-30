# convex-sse

Keep Convex apps working for users behind firewalls that block WebSockets.

Convex's reactive client talks to `wss://<deployment>.convex.cloud/api/<version>/sync`
over a single WebSocket. Some corporate and DPI firewalls strip the `Upgrade`
handshake, and Convex has no HTTP fallback. This repo tunnels that WebSocket over
SSE plus HTTP POST, which gets through those firewalls. Live queries, mutations,
and auth all keep working.

The only change an app makes is one option on the Convex client:

```ts
new ConvexReactClient(url, { webSocketConstructor });
```

## How it works

```
  ┌──────────────────────────────┐
  │ Browser (WebSocket blocked)  │
  │   ConvexReactClient          │
  │   with ProxiedWebSocket      │
  │   (SSE + HTTP POST)          │
  └──────────────────────────────┘
          │   ▲
     POST │   │ SSE stream
    /send │   │ (GET /sse)
   /close ▼   │
  ┌──────────────────────────────┐
  │ Cloudflare Worker            │
  │   routes by sessionId to a   │
  │   Durable Object per session │
  └──────────────────────────────┘
          │   ▲
      wss ▼   │ wss
  ┌──────────────────────────────┐
  │ Convex deployment            │
  │   /api/<version>/sync        │
  └──────────────────────────────┘
```

- The client swaps in a `WebSocket`-compatible class. It opens an `EventSource`
  to the proxy for the server-to-client direction and POSTs outgoing frames.
- The Worker routes each session to a Durable Object, the single coordination
  point the separate `/sse` and `/send` requests share.
- The Durable Object opens the real WebSocket to Convex and bridges both directions.

A connection attempt tries the native WebSocket first and only falls back to the
proxy when that does not work, so users on open networks stay off it.

Three packages:

- `@geomesh/convex-sse` is the client, installed in apps.
- `@geomesh/convex-sse-protocol` is the wire protocol and bridge, bundled into the other two.
- `@geomesh/convex-sse-proxy` is the Cloudflare Worker, in `proxy/`.

## Use it in an app

```sh
bun add @geomesh/convex-sse
```

Hand Convex the constructor that `createConvexWebSocket` returns:

```ts
import { ConvexReactClient } from "convex/react";
import { createConvexWebSocket } from "@geomesh/convex-sse";

const convex = new ConvexReactClient(convexUrl, {
  webSocketConstructor: createConvexWebSocket({ proxyUrl: sseProxyUrl }),
});
```

No backend, schema, hook, or component changes, and nothing to await. Without a
`proxyUrl` it returns `undefined`, which Convex reads as native, so the same call
works whether or not a proxy is configured.

How a connection is chosen:

- The native WebSocket is tried first. If it opens and the backend answers, it
  is used as it is.
- If it is refused, the same attempt continues through the proxy. Convex sees one
  connection that took a little longer.
- If it has not opened after `openTimeoutMs` (default 3 s), the proxy is started
  beside it and whichever opens first carries the connection. A proxy that fails
  before it opens is started again after the same time, for as long as the
  native path is still pending.
- If nothing has opened after `connectTimeoutMs` (default 30 s), the attempt
  ends as failed and Convex retries.
- If a connection opens but the backend says nothing within `firstFrameTimeoutMs`
  (default 20 s) of the first frame sent, it is closed with code 4000 so that
  Convex reconnects on the other path. Each such cut doubles the wait for the
  next connection, on either path, up to four times the setting, so a backend
  that is merely slow still gets through. The wait goes back to the setting
  once the native path answers, or the proxy has carried a connection for 15 s
  or until Convex closed it. A forced path has no such deadline.

Which path the next connection starts on depends on where the backend actually
answered:

- An answer is any frame from the backend other than its keep-alive ping, which
  it sends every 15 s whether or not it hears this side.
- A close frame from the backend also shows that a path reaches it.
- New attempts start on the proxy for `retryNativeAfterMs` (default 5 minutes)
  once the backend has answered through a proxy that outran the native path, a
  native connection opened and answered nothing, or two native attempts in a row
  ended before the backend said anything. A connection already running on the
  proxy stays there until it drops.
- A proxy attempt that ends before the backend answered, or whose send fails
  at any time, drops that preference and puts the proxy at rest for a minute. At
  rest it is still tried when the native path is refused or slow, but native
  failures are not counted towards preferring it. An answer through the proxy
  ends the rest early.
- A proxy connection that had answered and then drops for another reason loses
  the preference without a rest, so the next attempt tries the native path first
  again. So does one that the backend closes with a close frame before
  answering or within 15 s, and one that Convex gives up after a minute without
  a frame. Convex closing it otherwise, or the backend closing it later than
  that, changes nothing.
- A proxy that outran a native connection and then never answered, or broke
  within 15 s, would win the next race and fail the same way. It is therefore
  started beside a slow native connection only after four times
  `openTimeoutMs`, and after a second such failure not at all for one attempt,
  which gives the native path that attempt to itself. This lasts until the
  proxy has carried a connection for 15 s, the native path fails an attempt, or
  the native path opens within `openTimeoutMs` and answers.
  A proxy whose connections keep breaking only after those 15 s is not held
  back, so it can keep outrunning a slow native path.

Force a path while testing with `?transport=proxy` or `?transport=native`.

## Client API

`@geomesh/convex-sse` exports:

- `createConvexWebSocket(options): typeof WebSocket | undefined` is the high-level
  entry point. It returns a `WebSocket` constructor to hand to Convex, or
  `undefined` when `proxyUrl` is omitted. Options:
  - `proxyUrl?: string` is the deployed proxy origin. Omit to stay native.
  - `search?: string` is the query string the `?transport=` override is read from
    (defaults to `location.search`).
  - `openTimeoutMs?: number` is how long a native connection may take to open
    before the proxy is started beside it (default 3000). The proxy is started
    by half of `connectTimeoutMs` at the latest.
  - `connectTimeoutMs?: number` is how long an attempt may go without either
    path opening (default 30000).
  - `firstFrameTimeoutMs?: number` is how long an opened connection may take to
    answer the first frame (default 20000). It doubles with every connection cut
    for being quiet, so a backend that needs longer for its first reply is cut a
    few times before it gets through; raise this for such a backend.
  - `retryNativeAfterMs?: number` is how long new attempts start on the proxy
    once it is preferred (default 300000).
  - `nativeWebSocket?: typeof WebSocket` replaces the global `WebSocket`.
  - `proxiedDeps?: ProxiedWebSocketDeps` overrides `EventSource`, `fetch`, and timeouts.
- `createFallbackWebSocketClass({ native, proxied, ... }): typeof WebSocket` is the
  fallback on its own, for two constructors of your choosing; leave `native` out
  for a class that only uses the proxy. What it has learned about the two paths is
  shared by the sockets it creates, so make one class per backend. Several
  clients of that backend can share it.
- `createProxiedWebSocketClass(proxyUrl, deps?): typeof WebSocket` returns a
  `WebSocket` constructor that always uses the proxy. Use it when you have
  already decided to proxy, or in a non-browser runtime. `deps` can inject
  `EventSourceCtor`, `fetch`, and `timeouts` (`{ connectMs, postMs }`,
  defaulting to 30s and 12s).
- `readTransportOverride(search): "native" | "proxy" | null` reads `?transport=`
  from a query string.
- Types: `Transport`, `ConvexWebSocketOptions`, `FallbackSocketOptions`, `ProxiedWebSocketDeps`, `SseSocketTimeouts`.

## Deploy the proxy

```sh
cd proxy
bun x wrangler deploy
```

One deployment fronts every project. Each app passes its own deployment as the
`backend` query param, and the proxy dials it only when its host matches
`ALLOWED_BACKENDS`, a comma-separated list of host patterns in the `vars` of
`wrangler.jsonc`. A pattern is an exact host or a `*.` wildcard for its subdomains.
Without the variable the proxy dials nothing.

The committed value is `*.convex.geomesh.de`, our Convex custom domains, so an app
uses the proxy once its deployment has such a domain. Any origin may call the
proxy: sessions carry no cookies, and the allowlist decides what it reaches.

A pull request runs the checks; a merge to `main` deploys the proxy. A change to
the client's `package.json` on `main` publishes the client when npm does not
have that version yet.

Change `name` and the custom-domain `routes` in `wrangler.jsonc` to your own.
Develop locally with `bun run dev`, the same workerd runtime as production.

## Proxy HTTP surface

The client opens one `GET /sse` stream per session and drives the rest by POST.

- `GET /sse?backend=<wss-url>&sessionId=<id>` opens the SSE stream of
  server-to-client events:
  - `open { secret }` carries the per-session secret, sent once.
  - `up_open` means the upstream WebSocket to Convex is open.
  - `msg { data }` is a frame from Convex.
  - `up_close { code, reason }` means the upstream closed.
- `POST /send` with body `{ data }` sends a client-to-server frame.
- `POST /close` with body `{ code?, reason? }` closes the session.
- `GET /health` returns `{ ok: true }`.

Each request reaches the session's Durable Object by `x-session-id` (or the
`sessionId` query param on `/sse`), and the POSTs are authorized by the secret in
the `x-session-secret` header.

## Develop

```sh
bun install
bun run typecheck   # tsc, per package
bun run check       # biome
bun run test        # unit suites (node) + worker suite (workerd)
```

Unit tests live in each package's `test/`. The worker suite runs the real Worker
and Durable Object in workerd (`@cloudflare/vitest-plugin`) with the
upstream Convex socket mocked. `e2e/` drives a real client against a real
deployment; see `e2e/README.md`.

## Caveats

- WebSocket-stripping firewalls only. This tunnels the Convex sync WebSocket
  (live queries, mutations, the `Authenticate` frame). The Convex client still
  talks plain HTTPS straight to the deployment host for other paths, including
  `@convex-dev/auth`'s background token refresh (a direct `POST /api/action`
  through an internal `ConvexHttpClient` the transport swap can't reach). That is
  fine for a firewall that strips the WebSocket `Upgrade` but allows HTTPS. A
  firewall that blocks that host outright leaves the app
  half-working: queries and mutations tunnel, but token refresh fails and the
  editor is silently logged out. Proxying `/api/*` is out of scope.
- SSE buffering. The Worker sets `text/event-stream` with `x-accel-buffering: no`
  and no compression to defeat proxy buffering. A firewall that still buffers
  can't be helped by SSE.
- Cost. Each firewalled client holds one open SSE stream and one live Durable
  Object. Size for a firewalled minority, not your whole audience.
- Auth tokens travel in-protocol over the tunnel, not in cookies, so the
  cross-origin proxy doesn't break login.
