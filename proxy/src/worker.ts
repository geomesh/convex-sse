import { isBackendAllowed, parseList } from "@geomesh/convex-sse-protocol";

export { SessionDurableObject } from "./session-do";

// Sessions carry no cookies and the backend allowlist decides what the proxy dials,
// so any origin may call it.
const CORS_HEADERS: Record<string, string> = {
  "access-control-allow-origin": "*",
  "access-control-allow-methods": "GET, POST, OPTIONS",
  "access-control-allow-headers": "content-type, x-session-id, x-session-secret",
  "access-control-max-age": "86400",
};

function withCors(response: Response): Response {
  const headers = new Headers(response.headers);
  for (const [key, value] of Object.entries(CORS_HEADERS)) headers.set(key, value);
  return new Response(response.body, {
    status: response.status,
    statusText: response.statusText,
    headers,
  });
}

function text(body: string, status: number): Response {
  return new Response(body, { status, headers: CORS_HEADERS });
}

function route(env: Env, sessionId: string, request: Request): Promise<Response> {
  return env.SESSIONS.get(env.SESSIONS.idFromName(sessionId)).fetch(request);
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url);

    if (request.method === "OPTIONS") {
      return new Response(null, { status: 204, headers: CORS_HEADERS });
    }

    if (url.pathname === "/health") return withCors(Response.json({ ok: true }));

    if (url.pathname === "/sse") {
      if (request.method !== "GET") return text("method not allowed", 405);
      const sessionId = url.searchParams.get("sessionId");
      const backend = url.searchParams.get("backend");
      if (!sessionId || !backend) return text("missing sessionId or backend", 400);
      if (!isBackendAllowed(backend, parseList(env.ALLOWED_BACKENDS))) {
        return text("backend not allowed", 403);
      }
      return withCors(await route(env, sessionId, request));
    }

    if (url.pathname === "/send" || url.pathname === "/close") {
      if (request.method !== "POST") return text("method not allowed", 405);
      const sessionId = request.headers.get("x-session-id");
      if (!sessionId) return text("missing session id", 400);
      return withCors(await route(env, sessionId, request));
    }

    return text("not found", 404);
  },
} satisfies ExportedHandler<Env>;
