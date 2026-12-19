/**
 * Same-origin bridge to the apps service the DSH plugin's host half runs.
 *
 * The panel's apps client normally talks to a separate process: a Tauri
 * command on the desktop, or an HTTP service on port 6180 in a browser. A page
 * served by the DeepSeek Harness Web GUI can use neither, so the plugin serves
 * the same `/v1` routes from the GUI's own origin (`__AGENT_WECHAT_APPS__`,
 * published into this page by the host half). The route is anonymous, and a
 * per-session nonce is what admits a call.
 *
 * When the page runs standalone (development server, desktop shell) the global
 * is absent and the client keeps its own configuration.
 */
export type AppsProxy = {
  /** Path of the bridge on the GUI origin, such as `/__agent-wechat-apps`. */
  http: string;
  /** Per-session nonce every request must carry. */
  nonce: string;
};

/** Read the bridge descriptor the DSH host half injected, if any. */
export function appsProxy(): AppsProxy | undefined {
  const value = (globalThis as { __AGENT_WECHAT_APPS__?: AppsProxy }).__AGENT_WECHAT_APPS__;
  if (!value || typeof value.http !== "string" || typeof value.nonce !== "string") {
    return undefined;
  }
  return value;
}

export type AppsBridgeTarget = {
  /** Absolute base URL the apps client appends its `/v1/...` paths to. */
  baseUrl: string;
  /** Nonce the client sends with every request. */
  nonce: string;
};

/** Base URL and nonce for the Host's apps service, when the bridge exists. */
export function appsBridgeTarget(): AppsBridgeTarget | undefined {
  const proxy = appsProxy();
  if (!proxy) return undefined;
  return { baseUrl: `${globalThis.location.origin}${proxy.http}`, nonce: proxy.nonce };
}
