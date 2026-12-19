import type { NativeCallWebSocketFactory } from "@agent-wechat/shared";
import { bootstrap, connect, type Connection } from "./connection.ts";

/**
 * Same-origin bridge to a local hub, provided by the DSH plugin's host half.
 *
 * A page served by the DeepSeek Harness Web GUI cannot reach a hub on another
 * port: the hub sends no CORS headers, so the browser rejects both `fetch` and
 * `WebSocket` before the request leaves the page. The plugin registers two
 * routes on the GUI origin (`__AGENT_WECHAT_HUB_PROXY__`, published into this
 * page by the host half) and forwards traffic to the hub from the server
 * process. Here we rewrite hub URLs onto those routes.
 *
 * When the page runs standalone (development server, desktop shell) the global
 * is absent and every function returns its input untouched.
 */
export type HubProxy = {
  http: string;
  ws: string;
  nonce: string;
  /** Hub endpoint the desktop app is connected to, published by the Host. */
  endpoint?: string;
};

/** Read the bridge descriptor the DSH host half injected, if any. */
export function hubProxy(): HubProxy | undefined {
  const value = (globalThis as { __AGENT_WECHAT_HUB_PROXY__?: HubProxy }).__AGENT_WECHAT_HUB_PROXY__;
  if (!value || typeof value.http !== "string" || typeof value.ws !== "string" || typeof value.nonce !== "string") {
    return undefined;
  }
  return value;
}

/**
 * Credentials for the automatic connection to the desktop hub.
 *
 * The Host publishes the endpoint it read from the desktop settings and fills
 * in the real Bearer token itself; the token name here is only a placeholder
 * the SDK sends, so the secret never enters page JavaScript.
 */
export type DesktopBridgeSession = { endpoint: string; token: string };

/** Read the desktop session the Host published, if it has one. */
export function desktopBridgeSession(): DesktopBridgeSession | undefined {
  const proxy = hubProxy();
  return proxy?.endpoint ? { endpoint: proxy.endpoint, token: "desktop-native-session" } : undefined;
}

/** Where this browser remembers the hub connection the user last made. */
const SAVED_CONNECTION_KEY = "agentwechat-hub-connection";

/** Hub address and access key saved after a successful connect. */
export type SavedHubConnection = { endpoint: string; token: string };

/**
 * Read the connection saved by an earlier successful connect.
 *
 * Stored values that do not parse or do not name an HTTP(S) address are
 * ignored, so a damaged entry only means the form asks again.
 *
 * @returns the saved address and access key, or undefined when nothing usable is stored.
 */
export function savedHubConnection(): SavedHubConnection | undefined {
  try {
    const raw = globalThis.localStorage?.getItem(SAVED_CONNECTION_KEY);
    if (!raw) return undefined;
    const value: unknown = JSON.parse(raw);
    if (!value || typeof value !== "object") return undefined;
    const { endpoint, token } = value as { endpoint?: unknown; token?: unknown };
    if (typeof endpoint !== "string" || typeof token !== "string" || token.length === 0) return undefined;
    const url = new URL(endpoint);
    if ((url.protocol !== "http:" && url.protocol !== "https:") || url.username || url.password) return undefined;
    return { endpoint: url.origin, token };
  } catch {
    return undefined;
  }
}

/**
 * Remember the hub address and access key so the next visit connects on its own.
 *
 * @param endpoint - the hub address that just accepted the connection.
 * @param token - the access key that worked.
 */
export function saveHubConnection(endpoint: string, token: string): void {
  try {
    const url = new URL(endpoint);
    if ((url.protocol !== "http:" && url.protocol !== "https:") || !token) return;
    globalThis.localStorage?.setItem(SAVED_CONNECTION_KEY, JSON.stringify({ endpoint: url.origin, token }));
  } catch {
    // Storage can be unavailable or full; the connection still works on this page.
  }
}

/** Port the `wx` daemon listens on when nothing else is configured. */
const DEFAULT_HUB = "http://127.0.0.1:6174";

/**
 * Address the connection form starts with.
 *
 * Standalone, the page is served by the hub itself, so its own origin is the
 * answer. In the DSH panel the page origin is the GUI, which serves no hub API;
 * the panel usually wants the local daemon, which is what this suggests.
 */
export function suggestedHubEndpoint(): string {
  return desktopBridgeSession()?.endpoint ?? (hubProxy() ? DEFAULT_HUB : globalThis.location.origin);
}

/**
 * Options that take the call socket through the bridge, when there is one.
 *
 * @param endpoint - the hub base URL the connection targets.
 */
function bridgeOptions(endpoint: string) {
  const webSocketFactory = bridgedWebSocketFactory(endpoint);
  return webSocketFactory ? { webSocketFactory } : undefined;
}

/**
 * The app's start-up connection.
 *
 * In the DSH panel the Host already knows the desktop hub's address and fills
 * in the real token itself, so connecting with that session opens the panel in
 * the same state as the desktop app, with no form to fill. Without a published
 * session this is the app's own `bootstrap()`, and the manual form remains the
 * fallback.
 *
 * A connection the user chose on the form is remembered, and opened first on
 * later visits without asking for the access key again.
 *
 * @param open - opens a hub connection; tests replace it.
 * @returns the connection, or null when the app has nothing to connect to.
 */
export async function bridgedBootstrap(
  open: (endpoint: string, token: string) => Promise<Connection> = bridgedConnect,
): Promise<Connection | null> {
  const saved = savedHubConnection();
  if (saved) return open(saved.endpoint, saved.token);
  const session = desktopBridgeSession();
  if (!session) return bootstrap();
  return connect(session.endpoint, session.token, false, bridgedFetch(session.endpoint), undefined, bridgeOptions(session.endpoint));
}

/**
 * Open a connection to the hub address the user gave.
 *
 * In the DSH panel the page origin is the GUI, so hub traffic has to travel
 * through the plugin's same-origin bridge; standalone, this is `connect()`.
 *
 * @param endpoint - the hub base URL to connect to.
 * @param token - the hub access key.
 * @returns the connection.
 */
export function bridgedConnect(endpoint: string, token: string): Promise<Connection> {
  return connect(endpoint, token, false, bridgedFetch(endpoint), undefined, bridgeOptions(endpoint));
}

/** Query string encoding a hub destination for one bridge route. */
function bridgeQuery(proxy: HubProxy, hub: URL, url: URL): string {
  const params = new URLSearchParams({
    target: hub.origin,
    path: `${url.pathname}${url.search}`,
    nonce: proxy.nonce,
  });
  return params.toString();
}

/**
 * Wrap a transport so hub requests travel through the GUI origin.
 *
 * Only requests to the hub this connection targets are rewritten; anything else
 * (avatars on the hub's CDN, for example) passes through unchanged.
 *
 * @param endpoint - the hub base URL the user connected to.
 * @param transport - the underlying fetch implementation.
 * @returns a transport that keeps hub calls same-origin when the bridge exists.
 */
export function bridgedFetch(endpoint: string, transport: typeof fetch = globalThis.fetch.bind(globalThis)): typeof fetch {
  const proxy = hubProxy();
  if (!proxy) return transport;
  const hub = new URL(endpoint);
  const origin = globalThis.location.origin;
  return (input, init) => {
    const url = new URL(input instanceof Request ? input.url : String(input));
    if (url.origin !== hub.origin || !url.pathname.startsWith("/v1/")) return transport(input, init);
    const target = `${origin}${proxy.http}?${bridgeQuery(proxy, hub, url)}`;
    // Keep the SDK's original BodyInit: reusing a Request as RequestInit turns a
    // JSON or multipart body into a streamed upload, which some servers refuse.
    if (!(input instanceof Request)) return transport(new Request(target, init));
    const request = new Request(input, init);
    if (["GET", "HEAD"].includes(request.method)) return transport(new Request(target, request));
    return request.arrayBuffer().then((body) =>
      transport(
        new Request(target, {
          method: request.method,
          headers: request.headers,
          body,
          signal: request.signal,
          cache: request.cache,
          credentials: request.credentials,
          redirect: request.redirect,
          mode: request.mode,
          integrity: request.integrity,
          referrer: request.referrer,
          referrerPolicy: request.referrerPolicy,
        }),
      ),
    );
  };
}

/**
 * Build a call-socket factory that tunnels through the bridge.
 *
 * Call sockets are the only WebSocket the client opens. The bridge exposes one
 * exact upgrade path, so the hub path — including its one-time ticket — travels
 * in the query string.
 *
 * @param endpoint - the hub base URL the user connected to.
 * @param create - WebSocket constructor, injectable for tests.
 * @returns a factory the call transport can use, or undefined without a bridge.
 */
export function bridgedWebSocketFactory(
  endpoint: string,
  create: (url: string) => WebSocket = (url) => new WebSocket(url),
): NativeCallWebSocketFactory | undefined {
  const proxy = hubProxy();
  if (!proxy) return undefined;
  const hub = new URL(endpoint);
  return (rawUrl) => {
    const url = new URL(rawUrl);
    if (!url.pathname.startsWith("/v1/")) throw Error("Unexpected hub websocket");
    const scheme = globalThis.location.protocol === "https:" ? "wss:" : "ws:";
    const target = `${scheme}//${globalThis.location.host}${proxy.ws}?${bridgeQuery(proxy, hub, url)}`;
    return create(target) as unknown as ReturnType<NativeCallWebSocketFactory>;
  };
}
