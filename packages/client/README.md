# @geomesh/convex-sse

Lets a Convex client reach its backend on networks that block WebSockets.
Every connection tries the native WebSocket first and falls back to an SSE-plus-POST proxy when that is refused, slow or silent.

```ts
import { ConvexReactClient } from "convex/react";
import { createConvexWebSocket } from "@geomesh/convex-sse";

const convex = new ConvexReactClient(convexUrl, {
  webSocketConstructor: createConvexWebSocket({ proxyUrl }),
});
```

The proxy is a Cloudflare Worker you deploy yourself.
How to deploy it, how a connection is chosen and the full API are in the [repository](https://github.com/geomesh/convex-sse#readme).
