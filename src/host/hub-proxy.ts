/**
 * Same-origin bridge from the DSH Web GUI to a local agent-wechat hub.
 *
 * The hub (`wechat-api`) answers on its own port and sends no CORS headers, and
 * its call WebSockets additionally reject cross-origin `Origin` values
 * (`check_origin` in `calls.rs` compares the origin authority with `Host`). A
 * panel served by the GUI therefore cannot talk to `http://127.0.0.1:6174`
 * directly: the browser blocks both the `fetch` and the `WebSocket`.
 *
 * This module removes that boundary by making the GUI origin the hub's origin.
 * The browser calls `${guiOrigin}${HTTP_PATH}?target=…&path=…&nonce=…`, the
 * Host half forwards the request to the hub, and the response — including the
 * `text/event-stream` feed and binary media — streams back unchanged. Call
 * sockets use a transparent TCP tunnel at {@link WS_PATH}: the DSH web server
 * dispatches upgrades by exact pathname only, so every socket shares that one
 * path and carries its destination in the query string. The tunnel rewrites
 * nothing but the transport, and drops `Origin`/`Cookie` so the hub sees a
 * first-party request.
 *
 * Scope limits, because these routes are reachable without DSH authentication:
 * the target must be a loopback HTTP(S) origin, the forwarded path must be a
 * `/v1/` hub route, and callers must present the per-session {@link HUB_PROXY}
 * nonce that this plugin injects into the GUI page.
 *
 * @module
 */
import { randomUUID } from 'node:crypto'
import { existsSync, readFileSync } from 'node:fs'
import { homedir, platform as osPlatform } from 'node:os'
import { join } from 'node:path'
import { connect as netConnect } from 'node:net'
import { Readable } from 'node:stream'
import { connect as tlsConnect } from 'node:tls'

import type { Context } from '@deepseek-ai/cordis'
import type { IndexInjection } from '@deepseek-ai/dsh-host-webserver'

/** Global this plugin publishes in the GUI page for the client bundle. */
export const HUB_PROXY = '__AGENT_WECHAT_HUB_PROXY__'

/** Prefix route answering proxied hub HTTP requests. */
export const HTTP_PATH = '/__agent-wechat-hub'

/** Exact route tunnelling one hub WebSocket upgrade. */
export const WS_PATH = '/__agent-wechat-hub/ws'

/** Largest request body forwarded in one proxied HTTP call. */
const MAX_BODY_BYTES = 64 * 1024 * 1024

/** Hop-by-hop and browser-only headers never forwarded to the hub. */
const DROP_REQUEST_HEADERS = new Set([
  'connection',
  'content-length',
  'cookie',
  'host',
  'origin',
  'referer',
  'transfer-encoding',
  'upgrade',
])

/** Hop-by-hop response headers managed by this server, not the hub. */
const DROP_RESPONSE_HEADERS = new Set(['connection', 'keep-alive', 'transfer-encoding'])

/** Client-visible description of the bridge, injected into the GUI page. */
export interface HubProxyDescriptor {
  /** Prefix for proxied HTTP requests. */
  http: string
  /** Exact path for tunnelled WebSocket upgrades. */
  ws: string
  /** Per-session secret required by both routes. */
  nonce: string
  /** Hub endpoint read from the desktop app settings, when available. */
  endpoint?: string
}

/** Credential reference naming the desktop hub owner token in DSH's store. */
export const TOKEN_CREDENTIAL_REF = 'WECHAT_DAEMON_TOKEN'

/** Placeholder the page sends; the Host replaces it with the real token. */
export const DESKTOP_SESSION_TOKEN = 'desktop-native-session'

/** Path of Tauri's app config directory, relative to the user's roaming data. */
const TAURI_CONFIG_SEGMENTS = ['io.github.thisnick.agent-wechat', 'settings', 'desktop.json']

/**
 * Read the endpoint the desktop app is currently connected to.
 *
 * Tauri stores it in `desktop.json` (never the token — see config.rs). The
 * endpoint is only an address, so it is safe to expose to the page; the real
 * owner token stays on the Host side.
 *
 * @returns the active connection's endpoint, or undefined if unavailable.
 */
export function desktopEndpoint(): string | undefined {
  const home = homedir()
  const roots = osPlatform() === 'win32'
    ? [process.env.APPDATA || join(home, 'AppData', 'Roaming')]
    : [process.env.XDG_CONFIG_HOME || join(home, '.config')]
  for (const root of roots) {
    try {
      const path = join(root, ...TAURI_CONFIG_SEGMENTS)
      if (!existsSync(path)) continue
      const config = JSON.parse(readFileSync(path, 'utf8')) as {
        active?: string
        connections?: Array<{ id?: string; endpoint?: string }>
        localPort?: number
      }
      const active = config.connections?.find(c => c.id === config.active) ?? config.connections?.[0]
      const endpoint = active?.endpoint ?? (typeof config.localPort === 'number' ? `http://127.0.0.1:${config.localPort}` : undefined)
      if (!endpoint) continue
      const url = new URL(endpoint)
      if ((url.protocol === 'http:' || url.protocol === 'https:') && !url.username && !url.password && isLoopbackHostname(url.hostname)) return url.origin
    } catch {
      // Absent, unreadable or malformed settings simply leave auto-connect off.
    }
  }
  return undefined
}

/**
 * Resolve the hub owner token from DSH's credential store.
 *
 * The reference already holds the same value as the desktop app's OS keyring
 * (verified against Windows Credential Manager), so this avoids touching the
 * keyring and keeps the secret out of files and the browser.
 *
 * @param ctx - Host context with an optional credentials service.
 * @returns the token, or undefined when no credential is configured.
 */
export async function resolveHubToken(ctx: Context): Promise<string | undefined> {
  type Credentials = { resolve(ref: string): Promise<{ value: string } | undefined> }
  const scope = ctx as unknown as { credentials?: Credentials }
  // `credentials` is injected into this fiber (see src/index.ts); it is a
  // required DSH service, so a direct read is the supported path.
  const credentials = scope.credentials
  if (!credentials) return undefined
  try {
    const hit = await credentials.resolve(TOKEN_CREDENTIAL_REF)
    return hit?.value || undefined
  } catch {
    return undefined
  }
}

/**
 * Read one loopback hub origin from a proxy request.
 * @param raw - the `target` query parameter value.
 * @returns the origin, or undefined when it is not a bare loopback HTTP(S) origin.
 */
function parseTarget(raw: string | null): URL | undefined {
  if (!raw) return undefined
  let url: URL
  try {
    url = new URL(raw)
  } catch {
    return undefined
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return undefined
  if (url.username || url.password || url.hash) return undefined
  if (url.pathname !== '/' || url.search) return undefined
  if (!isLoopbackHostname(url.hostname)) return undefined
  return url
}

/**
 * Accept only hostnames that name this machine.
 * @param hostname - URL hostname without brackets.
 * @returns whether the address is a loopback literal or `localhost`.
 */
function isLoopbackHostname(hostname: string): boolean {
  const bare = hostname.replace(/^\[|\]$/g, '').toLowerCase()
  if (bare === 'localhost') return true
  if (bare === '::1') return true
  return /^127\.\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(bare)
}

/**
 * Read the hub path to forward.
 * @param raw - the `path` query parameter value, path plus query.
 * @returns the path, or undefined unless it is a `/v1/…` hub route.
 */
function parseForwardPath(raw: string | null): string | undefined {
  if (!raw || !raw.startsWith('/v1/')) return undefined
  if (raw.includes('..') || raw.includes('\\')) return undefined
  if (/[\r\n]/.test(raw)) return undefined
  return raw
}

/**
 * Build the upstream URL for one proxied request.
 * @param target - validated hub origin.
 * @param path - validated hub path with query.
 * @returns the absolute upstream URL.
 */
function upstreamUrl(target: URL, path: string): URL {
  return new URL(`${target.origin}${path}`)
}

/**
 * Copy the request's headers, dropping browser-only and hop-by-hop entries.
 * @param headers - the incoming request headers.
 * @returns a plain header record safe to forward.
 */
export function forwardHeaders(headers: NodeJS.Dict<string | string[]>, token?: string): Record<string, string> {
  const forwarded: Record<string, string> = {}
  let placeholderAuthorization = false
  for (const [name, value] of Object.entries(headers)) {
    if (value === undefined) continue
    const key = name.toLowerCase()
    if (DROP_REQUEST_HEADERS.has(key)) continue
    const text = Array.isArray(value) ? value.join(', ') : value
    if (key === 'authorization') {
      // Auto-connect uses a placeholder so the real token never reaches the
      // page; only that placeholder is replaced, leaving manual tokens intact.
      if (text === `Bearer ${DESKTOP_SESSION_TOKEN}`) placeholderAuthorization = true
      else forwarded[key] = text
      continue
    }
    forwarded[key] = text
  }
  // Mirror the desktop shell: the browser sends a placeholder and only the
  // Host knows the real token, so no secret reaches page JavaScript.
  if (placeholderAuthorization && token) forwarded.authorization = `Bearer ${token}`
  // The hub answers identity bytes; the panel decodes them itself.
  forwarded['accept-encoding'] = 'identity'
  return forwarded
}

/**
 * Read one request body into a buffer.
 * @param req - the incoming request.
 * @returns the body bytes, or undefined when the request has none.
 */
async function readBody(req: import('node:http').IncomingMessage): Promise<Buffer | undefined> {
  const chunks: Buffer[] = []
  let total = 0
  for await (const chunk of req) {
    const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk as Uint8Array)
    total += buffer.length
    if (total > MAX_BODY_BYTES) throw new Error('agent-wechat-hub: request body too large')
    chunks.push(buffer)
  }
  return chunks.length ? Buffer.concat(chunks) : undefined
}

/**
 * Answer one proxied hub request by streaming the hub's response back.
 * @param target - validated hub origin.
 * @param path - validated hub path with query.
 * @param req - the panel's request.
 * @param res - the response the panel reads.
 * @param token - resolved owner token injected as the Bearer authorization.
 */
async function proxyHttp(
  target: URL,
  path: string,
  req: import('node:http').IncomingMessage,
  res: import('node:http').ServerResponse,
  token?: string,
): Promise<void> {
  const method = req.method ?? 'GET'
  const body = method === 'GET' || method === 'HEAD' ? undefined : await readBody(req)
  const init: RequestInit = { method, headers: forwardHeaders(req.headers, token), redirect: 'manual' }
  if (body) init.body = new Uint8Array(body)
  const upstream = await fetch(upstreamUrl(target, path), init)
  const headers = new Headers(upstream.headers)
  for (const name of DROP_RESPONSE_HEADERS) headers.delete(name)
  res.writeHead(upstream.status, Object.fromEntries(headers))
  if (!upstream.body || method === 'HEAD') {
    res.end()
    return
  }
  const stream = Readable.fromWeb(upstream.body as unknown as import('node:stream/web').ReadableStream)
  stream.on('error', () => res.destroy())
  res.on('close', () => stream.destroy())
  stream.pipe(res)
}

/**
 * Tunnel one hub WebSocket upgrade through raw TCP.
 *
 * Nothing is parsed: the client's `Sec-WebSocket-Key` reaches the hub, the hub's
 * `101` reaches the client, and frames pass through with their masks intact.
 * Only the request line, `Host`, and the dropped browser headers differ.
 *
 * @param target - validated hub origin.
 * @param path - validated hub path with query, carrying the call ticket.
 * @param req - the panel's upgrade request.
 * @param socket - the client socket handed over by the DSH web server.
 * @param head - bytes already read from the client.
 * @param token - resolved owner token injected as the Bearer authorization.
 */
function proxyUpgrade(
  target: URL,
  path: string,
  req: import('node:http').IncomingMessage,
  socket: import('node:stream').Duplex,
  head: Buffer,
  token?: string,
): void {
  const port = Number(target.port || (target.protocol === 'https:' ? 443 : 80))
  const upstream = target.protocol === 'https:'
    ? tlsConnect({ port, host: target.hostname, servername: target.hostname })
    : netConnect({ port, host: target.hostname })
  upstream.on('error', () => socket.destroy())
  upstream.on('close', () => socket.destroy())
  socket.on('error', () => upstream.destroy())
  socket.on('close', () => upstream.destroy())
  upstream.on('connect', () => {
    const headers = forwardHeaders(req.headers, token)
    headers.host = target.host
    const lines = [`GET ${path} HTTP/1.1`]
    for (const [name, value] of Object.entries(headers)) lines.push(`${name}: ${value}`)
    upstream.write(`${lines.join('\r\n')}\r\n\r\n`)
    if (head.length) upstream.write(head)
    upstream.pipe(socket)
    socket.pipe(upstream)
  })
}

/** One live set of bridge routes, shared by every activation in this process. */
interface ActiveBridge {
  descriptor: HubProxyDescriptor
  disposers: Array<() => unknown>
  activations: number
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
}

/**
 * Register the hub bridge routes and publish its descriptor to the GUI page.
 * @param ctx - Host plugin context with an active `webServer`.
 * @returns a disposer for everything this call registered.
 */
export function applyHubProxy(ctx: Context): () => void {
  const live = bridge
  if (live !== undefined) {
    live.activations += 1
    return () => { retire(live) }
  }

  const state: ActiveBridge = {
    descriptor: { http: HTTP_PATH, ws: WS_PATH, nonce: randomUUID(), endpoint: desktopEndpoint() },
    disposers: [],
    activations: 1,
  }
  bridge = state
  const descriptor = state.descriptor
  const disposers = state.disposers
  // Resolve on every request so a rotated credential takes effect immediately
  // (matching DSH's per-operation credential doctrine). The value never leaves
  // the Host process; page code only ever sees the placeholder token.
  const token = () => resolveHubToken(ctx)

  disposers.push(ctx.on('webserver/index-inject', (table: IndexInjection[]) => {
    table.push({ kind: 'global', name: HUB_PROXY, value: descriptor })
  }))

  disposers.push(ctx.webServer.register({
    kind: 'prefix',
    path: HTTP_PATH,
    auth: 'anonymous',
    handler: async (req, res) => {
      const url = new URL(req.url ?? '/', 'http://webserver.invalid')
      const target = parseTarget(url.searchParams.get('target'))
      const path = parseForwardPath(url.searchParams.get('path'))
      const nonce = url.searchParams.get('nonce')
      if (!target || !path) {
        res.writeHead(400, { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'no-store' })
        res.end('agent-wechat-hub: invalid target')
        return
      }
      if (nonce !== descriptor.nonce) {
        res.writeHead(403, { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'no-store' })
        res.end('agent-wechat-hub: forbidden')
        return
      }
      try {
        await proxyHttp(target, path, req, res, await token())
      } catch (error) {
        if (res.headersSent) {
          res.destroy()
          return
        }
        const message = error instanceof Error ? error.message : String(error)
        res.writeHead(502, { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'no-store' })
        res.end(`agent-wechat-hub: ${message}`)
      }
    },
  }))

  disposers.push(ctx.webServer.registerUpgrade({
    path: WS_PATH,
    auth: 'anonymous',
    handler: (req, socket, head) => {
      const url = new URL(req.url ?? '/', 'http://webserver.invalid')
      const target = parseTarget(url.searchParams.get('target'))
      const path = parseForwardPath(url.searchParams.get('path'))
      const nonce = url.searchParams.get('nonce')
      if (!target || !path || nonce !== descriptor.nonce) {
        socket.end('HTTP/1.1 403 Forbidden\r\nConnection: close\r\nContent-Length: 9\r\n\r\nforbidden')
        return
      }
      void token().then(resolved => proxyUpgrade(target, path, req, socket, head, resolved))
    },
  }))

  return () => { retire(state) }
}
