/**
 * Host half of the agent-wechat client UI plugin.
 *
 * The panel itself is a client bundle exported at `./client`. The host half
 * exists for one reason: a browser page served by the DSH Web GUI cannot reach
 * a local agent-wechat hub directly. The hub sends no CORS headers, so every
 * cross-origin `fetch` and `WebSocket` from the GUI page is rejected before it
 * leaves the browser. `./host/hub-proxy.ts` registers same-origin bridge routes
 * on the GUI's own origin, publishes their descriptor to the page as
 * `__AGENT_WECHAT_HUB_PROXY__`, and the client panel routes hub traffic through
 * them.
 *
 * The bridge is registered only while the web server exists: a DSH session
 * running without the Web GUI has nothing to serve and the panel cannot open.
 */
import type { Context } from '@deepseek-ai/cordis'

import { applyHubProxy } from './host/hub-proxy.ts'

export const inject = ['webServer', 'credentials']

/**
 * Register the same-origin hub bridge for the panel's lifetime.
 * @param ctx - Host plugin context.
 */
export function apply(ctx: Context): void {
  ctx.effect(() => applyHubProxy(ctx))
}
