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
 *
 * `./host/apps-service.ts` does the same for the panel's apps (today: todo):
 * it serves the desktop `apps-service` HTTP API from the GUI's own origin,
 * backed by a local SQLite file, so the panel needs no second process.
 */
import type { Context } from '@deepseek-ai/cordis'

import { applyAppsService } from './host/apps-service.ts'
import { applyHubProxy } from './host/hub-proxy.ts'

export const inject = ['webServer', 'credentials']

/**
 * Register the same-origin hub bridge and apps service for the panel's lifetime.
 * @param ctx - Host plugin context.
 */
export function apply(ctx: Context): void {
  ctx.effect(() => {
    const disposeHub = applyHubProxy(ctx)
    const disposeApps = applyAppsService(ctx)
    return () => {
      disposeApps()
      disposeHub()
    }
  })
}
