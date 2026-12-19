/**
 * The plugin's apps service: the desktop `apps-service` HTTP API, served from
 * the GUI's own origin so the panel needs no second process and no CORS.
 *
 * The route is anonymous, because the panel is a page of the GUI itself; what
 * admits a call is the per-session nonce the Host publishes into the page
 * (`__AGENT_WECHAT_APPS__`). Requests carry it in the
 * `X-Agent-Wechat-Apps-Nonce` header, or in a `nonce` query parameter.
 *
 * Storage is one SQLite file (`node:sqlite`), opened on the first request.
 */
import { randomUUID } from 'node:crypto'
import { homedir } from 'node:os'
import { join } from 'node:path'

import type { IncomingMessage, ServerResponse } from 'node:http'
import type { Context } from '@deepseek-ai/cordis'
import type { IndexInjection } from '@deepseek-ai/dsh-host-webserver'

import { ApiError, methodNotAllowed, notFound, AppsStore, type AppModule, type AppsResponse } from './apps-core.ts'
import { createAssistantApp } from './apps-assistant.ts'
import { createReportApp } from './apps-report.ts'
import { todoApp } from './apps-todo.ts'

/** Global the Host publishes the bridge descriptor as. */
export const APPS_PROXY = '__AGENT_WECHAT_APPS__'

/** Prefix the bridge is mounted at on the GUI origin. */
export const APPS_PATH = '/__agent-wechat-apps'

const NONCE_HEADER = 'x-agent-wechat-apps-nonce'
const MAX_BODY_BYTES = 1024 * 1024

type LiveModule = AppModule & { dispose?: () => void }

export interface AppsProxyDescriptor {
  /** Path of the bridge on the GUI origin. */
  http: string
  /** Per-session nonce every request must carry. */
  nonce: string
}

/**
 * Where the apps database lives: `$AGENT_WECHAT_APPS_DB` when set, otherwise
 * `agent-wechat/apps.db` under the DSH home directory.
 */
export function defaultDbPath(): string {
  const override = process.env.AGENT_WECHAT_APPS_DB?.trim()
  if (override) return override
  const home = process.env.DSH_HOME?.trim() || join(homedir(), '.dsh')
  return join(home, 'agent-wechat', 'apps.db')
}

function openStore(dbPath: string, modules: readonly AppModule[]): AppsStore {
  const store = new AppsStore(dbPath)
  for (const module of modules) store.migrate(module.manifest.id, module.migrations)
  return store
}

/** Route one `/v1` request to an app module, or answer the service's own routes. */
export async function routeApps(
  modules: readonly AppModule[],
  store: AppsStore,
  method: string,
  path: string,
  query: URLSearchParams,
  body: unknown,
): Promise<AppsResponse> {
  if (path === '/v1/health') {
    if (method !== 'GET') throw methodNotAllowed()
    return { status: 200, body: { status: 'ok' } }
  }
  if (path === '/v1/apps') {
    if (method !== 'GET') throw methodNotAllowed()
    return { status: 200, body: { apps: modules.map((module) => module.manifest) } }
  }
  const match = /^\/v1\/apps\/([^/]+)(\/.*)?$/.exec(path)
  const module = match ? modules.find((candidate) => candidate.manifest.id === decodeURIComponent(match[1])) : undefined
  if (!module || !match) throw notFound('not found')
  return await module.handle(store, { method, path: match[2] ?? '/', query, body })
}

/** One live set of bridge routes, shared by every activation in this process. */
interface ActiveBridge {
  descriptor: AppsProxyDescriptor
  disposers: Array<() => unknown>
  activations: number
  dbPath: string
  modules: LiveModule[]
  store?: AppsStore
}

/**
 * The routes are process-wide while a Host may activate this plugin more than
 * once (a reload that adds the new fiber before removing the old one). The web
 * server rejects a second registration of the same path, so activations share
 * one registration and it is removed when the last one ends.
 */
let bridge: ActiveBridge | undefined

function retire(state: ActiveBridge): void {
  state.activations -= 1
  if (state.activations > 0) return
  if (bridge === state) bridge = undefined
  for (const dispose of state.disposers.splice(0).reverse()) {
    try {
      dispose()
    } catch {
      // Disposal is best effort: a route removed by an earlier disposer is fine.
    }
  }
  for (const module of state.modules) {
    try {
      module.dispose?.()
    } catch {
      // Disposal is best effort.
    }
  }
  try {
    state.store?.close()
  } catch {
    // Closing an already closed database is fine.
  }
  state.store = undefined
}

function storeFor(state: ActiveBridge): AppsStore {
  state.store ??= openStore(state.dbPath, state.modules)
  return state.store
}

function send(res: ServerResponse, result: AppsResponse): void {
  if (result.body === undefined) {
    res.writeHead(result.status, { 'cache-control': 'no-store' })
    res.end()
    return
  }
  const payload = JSON.stringify(result.body)
  res.writeHead(result.status, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
    'content-length': Buffer.byteLength(payload),
  })
  res.end(payload)
}

function sendError(res: ServerResponse, error: unknown): void {
  if (res.headersSent) {
    res.destroy()
    return
  }
  const api =
    error instanceof ApiError
      ? error
      : new ApiError('internal_error', 500, error instanceof Error ? error.message : 'internal error')
  send(res, { status: api.status, body: { error: { code: api.code, message: api.message } } })
}

/** Read and parse a JSON request body; an empty body is `undefined`. */
async function readJsonBody(req: IncomingMessage): Promise<unknown> {
  const chunks: Buffer[] = []
  let size = 0
  for await (const chunk of req) {
    const buffer = chunk as Buffer
    size += buffer.length
    if (size > MAX_BODY_BYTES) throw new ApiError('bad_request', 400, 'request body is too large')
    chunks.push(buffer)
  }
  const text = Buffer.concat(chunks).toString('utf8').trim()
  if (!text) return undefined
  try {
    return JSON.parse(text)
  } catch {
    throw new ApiError('bad_request', 400, 'request body must be valid JSON')
  }
}

/** Strip the mount prefix, whether or not the web server already removed it. */
function bridgePath(pathname: string): string {
  if (pathname === APPS_PATH) return '/'
  if (pathname.startsWith(`${APPS_PATH}/`)) return pathname.slice(APPS_PATH.length)
  return pathname
}

async function serve(req: IncomingMessage, res: ServerResponse, state: ActiveBridge): Promise<void> {
  const url = new URL(req.url ?? '/', 'http://webserver.invalid')
  const nonce = req.headers[NONCE_HEADER] ?? url.searchParams.get('nonce')
  if (nonce !== state.descriptor.nonce) {
    res.writeHead(403, { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'no-store' })
    res.end('agent-wechat-apps: forbidden')
    return
  }
  try {
    const body = await readJsonBody(req)
    send(res, await routeApps(state.modules, storeFor(state), req.method ?? 'GET', bridgePath(url.pathname), url.searchParams, body))
  } catch (error) {
    sendError(res, error)
  }
}

/**
 * Register the apps bridge route and publish its descriptor to the GUI page.
 * @param ctx - Host plugin context with an active `webServer`.
 * @param options - `dbPath` overrides the default database location.
 * @returns a disposer for everything this call registered.
 */
export function applyAppsService(ctx: Context, options: { dbPath?: string } = {}): () => void {
  const live = bridge
  if (live !== undefined) {
    live.activations += 1
    return () => { retire(live) }
  }

  const state: ActiveBridge = {
    descriptor: { http: APPS_PATH, nonce: randomUUID() },
    disposers: [],
    activations: 1,
    dbPath: options.dbPath ?? defaultDbPath(),
    modules: [todoApp, createAssistantApp(ctx), createReportApp(ctx)],
  }
  bridge = state

  state.disposers.push(ctx.on('webserver/index-inject', (table: IndexInjection[]) => {
    table.push({ kind: 'global', name: APPS_PROXY, value: state.descriptor })
  }))

  state.disposers.push(ctx.webServer.register({
    kind: 'prefix',
    path: APPS_PATH,
    auth: 'anonymous',
    handler: (req, res) => {
      void serve(req, res, state).catch(() => res.destroy())
    },
  }))

  return () => { retire(state) }
}
