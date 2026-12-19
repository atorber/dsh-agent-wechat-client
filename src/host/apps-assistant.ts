/**
 * The assistant app: `/v1/apps/assistant/...`, a chat with a real DSH session.
 *
 * Upstream's `apps-service` drives a separate `dsh` child process over
 * JSON-RPC. Here the plugin already runs inside DSH, so each WeChat thread's
 * conversation is an ordinary DSH session created through
 * `ctx.sessionController`; the HTTP contract the panel speaks is unchanged:
 * a SQLite timeline (`assistant_events`) polled with `afterSeq`, plus approval
 * and question endpoints answered from the panel.
 *
 * Human-in-the-loop requests are served by listeners registered on the
 * session's own Agent (`approval/request`, `user-questions/request`), so they
 * never reach another answerer and the panel is the only prompt.
 */
import { randomUUID } from 'node:crypto'
import { mkdirSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'

import type { Context } from '@deepseek-ai/cordis'

import {
  ApiError,
  asObject,
  badRequest,
  decodeSegment,
  methodNotAllowed,
  normalizeScope,
  notFound,
  optionalString,
  type AppModule,
  type AppRequest,
  type AppsResponse,
  type AppsStore,
  type Scope,
} from './apps-core.ts'

const DEFAULT_TITLE = 'New conversation'
const MAX_PROMPT_CHARS = 16_000
const MAX_CONTEXT_MESSAGES = 80
const MAX_POLL_WAIT_MS = 15_000
const PROMPT_TIMEOUT_MS = 30_000

type ApprovalOutcome = 'allowed-once' | 'rejected' | 'cancelled'
type EventKind =
  | 'user_message'
  | 'assistant_message'
  | 'tool_call'
  | 'tool_result'
  | 'approval_request'
  | 'approval_resolved'
  | 'question_request'
  | 'question_resolved'
  | 'status'
  | 'turn_error'

interface AnswerItem {
  id: string
  selected: string[]
  custom?: string
}

interface SessionRow {
  id: string
  dsh_session_id: string
  server_id: string
  account_id: string
  thread_id: string
  title: string
  status: string
  provider: string
  model: string
  cwd: string
  turn_count: number
  last_error: string | null
  created_at: number
  updated_at: number
}

interface EventRow {
  session_id: string
  seq: number
  kind: string
  payload: string
  created_at: number
}

/** The slice of `ctx.sessionController` this module relies on. */
interface Controller {
  create(request: { sessionId?: string; cwd?: string }): Promise<{ sessionId: string }>
  rename(request: { sessionId: string; title: string }): Promise<unknown>
  prompt(
    request: { requestId: string; sessionId: string; mode: 'queue' | 'steer'; content: Array<{ type: 'text'; text: string }> },
    signal: AbortSignal,
  ): Promise<unknown>
  cancel(request: { sessionId: string }): unknown
  resolveAgent(sessionId: string): Promise<{ agent?: LiveAgent; error?: { message?: string } }>
  observeEvent(
    request: { address: { kind: 'session'; sessionId: string } },
    signal: AbortSignal,
  ): AsyncIterable<{ type: string; event?: WireEvent }>
}

interface WireEvent {
  type: string
  seq: number
  data: unknown
}

interface LiveAgent {
  ctx: { on(name: string, listener: (...args: any[]) => unknown): () => void }
}

interface PendingApproval {
  sessionId: string
  resolve: (outcome: ApprovalOutcome) => void
}

interface PendingQuestion {
  sessionId: string
  resolve: (answer: { answers: AnswerItem[] } | undefined) => void
}

interface Watcher {
  abort: AbortController
  ready: Promise<void>
}

const MIGRATIONS = [
  {
    version: 1,
    sql: `CREATE TABLE assistant_sessions (
  id TEXT PRIMARY KEY,
  dsh_session_id TEXT NOT NULL,
  server_id TEXT NOT NULL,
  account_id TEXT NOT NULL,
  thread_id TEXT NOT NULL,
  title TEXT NOT NULL,
  status TEXT NOT NULL,
  provider TEXT NOT NULL,
  model TEXT NOT NULL,
  cwd TEXT NOT NULL,
  turn_count INTEGER NOT NULL DEFAULT 0,
  last_error TEXT,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE INDEX idx_assistant_sessions_scope ON assistant_sessions (server_id, account_id, thread_id, updated_at DESC);
CREATE TABLE assistant_events (
  session_id TEXT NOT NULL,
  seq INTEGER NOT NULL,
  kind TEXT NOT NULL,
  payload TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (session_id, seq),
  FOREIGN KEY (session_id) REFERENCES assistant_sessions (id) ON DELETE CASCADE
);`,
  },
] as const

const SESSION_COLUMNS =
  'id, dsh_session_id, server_id, account_id, thread_id, title, status, provider, model, cwd, turn_count, last_error, created_at, updated_at'

function truncate(text: string, max: number): string {
  const chars = Array.from(text)
  return chars.length <= max ? text : `${chars.slice(0, max - 1).join('')}…`
}

function mapSession(row: SessionRow) {
  return {
    id: row.id,
    dshSessionId: row.dsh_session_id,
    serverId: row.server_id,
    accountId: row.account_id,
    threadId: row.thread_id,
    title: row.title,
    status: row.status === 'running' ? 'running' : 'idle',
    provider: row.provider,
    model: row.model,
    cwd: row.cwd,
    turnCount: Number(row.turn_count),
    ...(row.last_error ? { lastError: row.last_error } : {}),
    createdAt: Number(row.created_at),
    updatedAt: Number(row.updated_at),
  }
}

function mapEvent(row: EventRow) {
  let payload: unknown = null
  try {
    payload = JSON.parse(row.payload)
  } catch {
    // A corrupt payload degrades to null rather than failing the poll.
  }
  return { sessionId: row.session_id, seq: Number(row.seq), kind: row.kind, payload, createdAt: Number(row.created_at) }
}

/** Where the assistant's DSH sessions run: a dedicated, empty working directory. */
export function assistantWorkspaceDir(): string {
  const home = process.env.DSH_HOME?.trim() || join(homedir(), '.dsh')
  return join(home, 'agent-wechat', 'assistant', 'workspace')
}

function toolResultPreview(data: unknown): string {
  const message = (data as { message?: { content?: unknown } } | null)?.message
  const content = message?.content
  if (!Array.isArray(content)) return ''
  const parts: string[] = []
  for (const block of content as Array<{ type?: string; text?: string }>) {
    if (block?.type === 'text' && typeof block.text === 'string') parts.push(block.text)
  }
  return truncate(parts.join('\n'), 800)
}

/** Fold one DSH session event into a timeline entry, or `undefined` when it has none. */
export function projectEvent(event: WireEvent): { kind: EventKind; payload: Record<string, unknown> } | undefined {
  const data = (event.data ?? {}) as Record<string, any>
  switch (event.type) {
    case 'assistant/message': {
      const content = data.message?.content
      if (!Array.isArray(content)) return undefined
      const text: string[] = []
      const reasoning: string[] = []
      for (const block of content) {
        if (block?.type === 'text' && typeof block.text === 'string' && block.text) text.push(block.text)
        if ((block?.type === 'reasoning' || block?.type === 'thinking') && typeof block.text === 'string' && block.text.trim()) {
          reasoning.push(block.text)
        }
      }
      if (text.length === 0 && reasoning.length === 0) return undefined
      const payload: Record<string, unknown> = { text: text.join('\n') }
      if (reasoning.length > 0) payload.reasoning = reasoning.join('\n\n')
      const model = data.message?.source?.model
      if (typeof model === 'string') payload.model = model
      return { kind: 'assistant_message', payload }
    }
    case 'tool/call': {
      const args = data.arguments
      const preview = typeof args === 'string' ? args : args === undefined ? '' : JSON.stringify(args)
      return {
        kind: 'tool_call',
        payload: {
          callId: typeof data.callId === 'string' ? data.callId : '',
          name: typeof data.name === 'string' ? data.name : 'tool',
          argumentsPreview: truncate(preview ?? '', 600),
        },
      }
    }
    case 'tool/result': {
      const callId = data.message?.toolCallId ?? data.callId
      return {
        kind: 'tool_result',
        payload: { callId: typeof callId === 'string' ? callId : '', preview: toolResultPreview(data) },
      }
    }
    default:
      return undefined
  }
}

function formatPrompt(text: string, quoted: Record<string, unknown> | undefined, context: Array<Record<string, unknown>>): string {
  const parts: string[] = []
  if (context.length > 0) {
    parts.push('<wechat_conversation>')
    for (const message of context) {
      const name = String(message.senderName ?? '').trim()
      const speaker = message.isSelf === true ? `Me (${name})` : name
      const stamp = typeof message.timestamp === 'string' && message.timestamp.trim() ? `[${message.timestamp.trim()}] ` : ''
      parts.push(`${stamp}${speaker}: ${String(message.text ?? '').trim()}`)
    }
    parts.push('</wechat_conversation>')
  }
  if (quoted) {
    const sender = typeof quoted.senderName === 'string' && quoted.senderName.trim() ? quoted.senderName.trim() : 'Message'
    parts.push(`<quoted_message sender="${sender}">\n${String(quoted.text ?? '').trim()}\n</quoted_message>`)
  }
  parts.push(text)
  return parts.join('\n\n')
}

function scopeFromBody(body: Record<string, unknown>): Scope {
  return normalizeScope(body)
}

/**
 * Build the assistant app against one Host context.
 * @param ctx - Host plugin context; `sessionController` is read lazily so the
 *   rest of the apps service works without it.
 * @param options.workspaceDir - working directory for the assistant's sessions.
 */
export function createAssistantApp(ctx: Context, options: { workspaceDir?: string } = {}): AppModule & { dispose(): void } {
  const workspaceDir = options.workspaceDir ?? assistantWorkspaceDir()
  const watchers = new Map<string, Watcher>()
  const attached = new WeakSet<object>()
  const approvals = new Map<string, PendingApproval>()
  const questions = new Map<string, PendingQuestion>()
  const waiters = new Map<string, Set<() => void>>()
  const initialized = new WeakSet<AppsStore>()

  function controller(): Controller {
    const service = (ctx as unknown as { get(name: string): unknown }).get('sessionController') as Controller | undefined
    if (!service) throw new ApiError('unavailable', 503, 'DSH session service is not available')
    return service
  }

  function available(): boolean {
    return (ctx as unknown as { get(name: string): unknown }).get('sessionController') !== undefined
  }

  function notify(sessionId: string): void {
    const set = waiters.get(sessionId)
    if (!set) return
    for (const wake of [...set]) wake()
  }

  function waitForChange(sessionId: string, ms: number): Promise<void> {
    return new Promise((resolve) => {
      let set = waiters.get(sessionId)
      if (!set) waiters.set(sessionId, (set = new Set()))
      const done = () => {
        clearTimeout(timer)
        set!.delete(done)
        if (set!.size === 0) waiters.delete(sessionId)
        resolve()
      }
      const timer = setTimeout(done, ms)
      set.add(done)
    })
  }

  function getSession(store: AppsStore, id: string, scope: Scope): SessionRow {
    const row = store.db
      .prepare(
        `SELECT ${SESSION_COLUMNS} FROM assistant_sessions WHERE id = ? AND server_id = ? AND account_id = ? AND thread_id = ?`,
      )
      .get(id, scope.serverId, scope.accountId, scope.threadId) as unknown as SessionRow | undefined
    if (!row) throw notFound('assistant session not found')
    return row
  }

  function sessionById(store: AppsStore, id: string): SessionRow | undefined {
    return store.db.prepare(`SELECT ${SESSION_COLUMNS} FROM assistant_sessions WHERE id = ?`).get(id) as unknown as
      | SessionRow
      | undefined
  }

  function appendEvent(store: AppsStore, sessionId: string, kind: EventKind, payload: unknown) {
    const now = Date.now()
    const body = JSON.stringify(payload ?? null)
    const row = store.db
      .prepare(
        `INSERT INTO assistant_events (session_id, seq, kind, payload, created_at)
         VALUES (?, COALESCE((SELECT MAX(seq) FROM assistant_events WHERE session_id = ?), 0) + 1, ?, ?, ?)
         RETURNING session_id, seq, kind, payload, created_at`,
      )
      .get(sessionId, sessionId, kind, body, now) as unknown as EventRow
    notify(sessionId)
    return mapEvent(row)
  }

  function setStatus(store: AppsStore, sessionId: string, status: 'idle' | 'running', lastError: string | null): void {
    store.db
      .prepare('UPDATE assistant_sessions SET status = ?, last_error = ?, updated_at = ? WHERE id = ?')
      .run(status, lastError, Date.now(), sessionId)
  }

  /** A restart cannot leave a turn running: settle whatever the last process left behind. */
  function settleOrphans(store: AppsStore): void {
    if (initialized.has(store)) return
    initialized.add(store)
    const rows = store.db.prepare("SELECT id FROM assistant_sessions WHERE status = 'running'").all() as unknown as Array<{
      id: string
    }>
    for (const { id } of rows) {
      setStatus(store, id, 'idle', null)
      appendEvent(store, id, 'status', { status: 'idle', stopped: true })
    }
  }

  /** Settle every pending panel request of a session, so no tool call waits forever. */
  function cancelPending(sessionId: string): void {
    for (const pending of [...approvals.values()]) {
      if (pending.sessionId === sessionId) pending.resolve('cancelled')
    }
    for (const pending of [...questions.values()]) {
      if (pending.sessionId === sessionId) pending.resolve(undefined)
    }
  }

  function handleTurnEnd(store: AppsStore, sessionId: string, data: Record<string, any>): void {
    const reason = data.reason ?? {}
    cancelPending(sessionId)
    if (reason.kind === 'error') {
      const message =
        typeof reason.error?.message === 'string' && reason.error.message ? reason.error.message : 'Assistant turn failed'
      const payload: Record<string, unknown> = { message: truncate(message, 800) }
      if (typeof reason.error?.code === 'string') payload.code = reason.error.code
      appendEvent(store, sessionId, 'turn_error', payload)
      setStatus(store, sessionId, 'idle', truncate(message, 800))
      appendEvent(store, sessionId, 'status', { status: 'idle' })
      return
    }
    setStatus(store, sessionId, 'idle', null)
    appendEvent(store, sessionId, 'status', reason.kind === 'interrupted' ? { status: 'idle', stopped: true } : { status: 'idle' })
  }

  /** Follow a session's live events until the watcher is aborted. */
  function watch(store: AppsStore, local: SessionRow): Watcher {
    const existing = watchers.get(local.id)
    if (existing) return existing
    const abort = new AbortController()
    let markReady!: () => void
    const ready = new Promise<void>((resolve) => (markReady = resolve))
    const watcher: Watcher = { abort, ready }
    watchers.set(local.id, watcher)
    void (async () => {
      try {
        const stream = controller().observeEvent(
          { address: { kind: 'session', sessionId: local.dsh_session_id } },
          abort.signal,
        )
        for await (const frame of stream) {
          if (abort.signal.aborted) break
          if (frame.type === 'ready') {
            markReady()
            continue
          }
          const event = frame.event
          if (!event) continue
          if (event.type === 'turn/end') {
            handleTurnEnd(store, local.id, (event.data ?? {}) as Record<string, any>)
            continue
          }
          const projected = projectEvent(event)
          if (projected) appendEvent(store, local.id, projected.kind, projected.payload)
        }
      } catch (error) {
        if (!abort.signal.aborted) {
          const message = error instanceof Error ? error.message : 'assistant event stream failed'
          try {
            appendEvent(store, local.id, 'turn_error', { message })
            setStatus(store, local.id, 'idle', message)
            appendEvent(store, local.id, 'status', { status: 'idle' })
          } catch {
            // The database may be closed while the plugin is shutting down.
          }
        }
      } finally {
        markReady()
        if (watchers.get(local.id) === watcher) watchers.delete(local.id)
      }
    })()
    return watcher
  }

  /** Register the panel as the only answerer of this session's approvals and questions. */
  function attach(store: AppsStore, local: SessionRow, agent: LiveAgent): void {
    if (attached.has(agent)) return
    attached.add(agent)
    const sessionId = local.id

    agent.ctx.on('approval/request', (request: any) => {
      return new Promise<ApprovalOutcome>((resolve) => {
        const requestId = randomUUID()
        const signal: AbortSignal | undefined = request?.signal
        const settle = (outcome: ApprovalOutcome) => {
          if (!approvals.delete(requestId)) return
          resolve(outcome)
          try {
            appendEvent(store, sessionId, 'approval_resolved', { requestId, outcome })
          } catch {
            // The database may be closed during shutdown.
          }
        }
        approvals.set(requestId, { sessionId, resolve: settle })
        appendEvent(store, sessionId, 'approval_request', {
          requestId,
          toolName: String(request?.toolName ?? 'tool'),
          callId: request?.callId ?? null,
          reason: request?.reason ?? null,
        })
        if (signal) {
          if (signal.aborted) settle('cancelled')
          else signal.addEventListener('abort', () => settle('cancelled'), { once: true })
        }
      })
    })

    agent.ctx.on('user-questions/request', (request: any) => {
      return new Promise((resolve, reject) => {
        const requestId = randomUUID()
        const signal: AbortSignal | undefined = request?.signal
        const finish = (answer: { answers: AnswerItem[] } | undefined) => {
          if (!questions.delete(requestId)) return
          if (answer) resolve(answer)
          else reject(new Error('The question was cancelled'))
          try {
            appendEvent(store, sessionId, 'question_resolved', answer ? { requestId } : { requestId, cancelled: true })
          } catch {
            // The database may be closed during shutdown.
          }
        }
        questions.set(requestId, { sessionId, resolve: finish })
        appendEvent(store, sessionId, 'question_request', { requestId, questions: request?.questions ?? [] })
        if (signal) {
          if (signal.aborted) finish(undefined)
          else signal.addEventListener('abort', () => finish(undefined), { once: true })
        }
      })
    })
  }

  /** Name the DSH session too, so DSH's own session list shows the chat-derived title. */
  async function nameDshSession(sessionId: string, title: string): Promise<void> {
    try {
      await controller().rename({ sessionId, title })
    } catch {
      // The DSH session name is a convenience; the assistant session stays usable without it.
    }
  }

  async function createRow(store: AppsStore, scope: Scope, title: string): Promise<SessionRow> {
    mkdirSync(workspaceDir, { recursive: true })
    const id = randomUUID()
    const created = await controller().create({ sessionId: `aw-${id}`, cwd: workspaceDir })
    if (title !== DEFAULT_TITLE) await nameDshSession(String(created.sessionId), title)
    const now = Date.now()
    store.db
      .prepare(
        `INSERT INTO assistant_sessions (${SESSION_COLUMNS})
         VALUES (?, ?, ?, ?, ?, ?, 'idle', '', '', ?, 0, NULL, ?, ?)`,
      )
      .run(id, String(created.sessionId), scope.serverId, scope.accountId, scope.threadId, title, workspaceDir, now, now)
    return sessionById(store, id)!
  }

  async function sendMessage(store: AppsStore, id: string, body: Record<string, unknown>): Promise<AppsResponse> {
    const scope = scopeFromBody(body)
    const text = typeof body.text === 'string' ? body.text.trim() : ''
    if (!text) throw badRequest('text is required')
    if (Array.from(text).length > MAX_PROMPT_CHARS) throw badRequest('text exceeds maximum length')
    const context = Array.isArray(body.chatContext) ? (body.chatContext as Array<Record<string, unknown>>) : []
    if (context.length > MAX_CONTEXT_MESSAGES) throw badRequest(`chatContext exceeds ${MAX_CONTEXT_MESSAGES} messages`)
    const quoted =
      body.quotedMessage && typeof body.quotedMessage === 'object' ? (body.quotedMessage as Record<string, unknown>) : undefined

    const existing = getSession(store, id, scope)
    if (existing.status === 'running') throw new ApiError('conflict', 409, 'assistant session is already processing a message')
    const api = controller()

    const resolved = await api.resolveAgent(existing.dsh_session_id)
    if (!resolved.agent) throw new ApiError('unavailable', 503, resolved.error?.message ?? 'assistant session is unavailable')
    attach(store, existing, resolved.agent)
    await watch(store, existing).ready

    const newTitle = existing.turn_count === 0 && existing.title === DEFAULT_TITLE ? truncate(text, 36) : existing.title
    if (newTitle !== existing.title) await nameDshSession(existing.dsh_session_id, newTitle)
    store.db
      .prepare(
        'UPDATE assistant_sessions SET status = ?, title = ?, turn_count = turn_count + 1, last_error = NULL, updated_at = ? WHERE id = ?',
      )
      .run('running', newTitle, Date.now(), id)
    const event = appendEvent(store, id, 'user_message', {
      text,
      quotedMessage: quoted
        ? { messageId: quoted.messageId, senderName: quoted.senderName, text: truncate(String(quoted.text ?? ''), 500) }
        : null,
      contextCount: context.length,
    })

    try {
      await api.prompt(
        {
          requestId: randomUUID(),
          sessionId: existing.dsh_session_id,
          mode: 'queue',
          content: [{ type: 'text', text: formatPrompt(text, quoted, context) }],
        },
        AbortSignal.timeout(PROMPT_TIMEOUT_MS),
      )
    } catch (error) {
      const message = error instanceof Error ? error.message : 'failed to submit the prompt'
      setStatus(store, id, 'idle', message)
      appendEvent(store, id, 'turn_error', { message })
      appendEvent(store, id, 'status', { status: 'idle' })
      throw new ApiError('unavailable', 503, message)
    }
    return { status: 202, body: { session: mapSession(sessionById(store, id)!), event } }
  }

  async function pollEvents(store: AppsStore, id: string, query: URLSearchParams): Promise<AppsResponse> {
    const scope = normalizeScope({
      serverId: query.get('serverId'),
      accountId: query.get('accountId'),
      threadId: query.get('threadId'),
    })
    const afterSeq = Number.parseInt(query.get('afterSeq') ?? '0', 10) || 0
    const waitMs = Math.min(Math.max(Number.parseInt(query.get('waitMs') ?? '0', 10) || 0, 0), MAX_POLL_WAIT_MS)
    const list = () =>
      (
        store.db
          .prepare(
            'SELECT session_id, seq, kind, payload, created_at FROM assistant_events WHERE session_id = ? AND seq > ? ORDER BY seq ASC',
          )
          .all(id, afterSeq) as unknown as EventRow[]
      ).map(mapEvent)

    const session = getSession(store, id, scope)
    let events = list()
    if (events.length === 0 && session.status === 'running' && waitMs > 0) {
      await waitForChange(id, waitMs)
      events = list()
    }
    const latest = getSession(store, id, scope)
    return {
      status: 200,
      body: { session: mapSession(latest), events, latestSeq: events.length ? events[events.length - 1].seq : afterSeq },
    }
  }

  async function stopSession(store: AppsStore, id: string, body: Record<string, unknown>): Promise<AppsResponse> {
    const scope = scopeFromBody(body)
    const row = getSession(store, id, scope)
    if (row.status === 'running') {
      cancelPending(id)
      try {
        controller().cancel({ sessionId: row.dsh_session_id })
      } catch {
        // A turn that already ended has nothing to cancel.
      }
      // `turn/end` settles the status; make the stop visible even if the turn was already gone.
      const watching = watchers.has(id)
      if (!watching) {
        setStatus(store, id, 'idle', null)
        appendEvent(store, id, 'status', { status: 'idle', stopped: true })
      }
    }
    return { status: 200, body: { session: mapSession(sessionById(store, id)!) } }
  }

  function respondApproval(store: AppsStore, id: string, requestId: string, body: Record<string, unknown>): AppsResponse {
    const scope = scopeFromBody(body)
    getSession(store, id, scope)
    const outcome = body.outcome
    if (outcome !== 'allowed-once' && outcome !== 'rejected' && outcome !== 'cancelled') throw badRequest('invalid outcome')
    const pending = approvals.get(requestId)
    if (!pending || pending.sessionId !== id) throw notFound('approval request not found')
    pending.resolve(outcome)
    return { status: 204 }
  }

  function respondQuestion(store: AppsStore, id: string, requestId: string, body: Record<string, unknown>): AppsResponse {
    const scope = scopeFromBody(body)
    getSession(store, id, scope)
    const pending = questions.get(requestId)
    if (!pending || pending.sessionId !== id) throw notFound('question request not found')
    if (body.cancelled === true) {
      pending.resolve(undefined)
    } else {
      const answers = Array.isArray(body.answers) ? (body.answers as AnswerItem[]) : []
      pending.resolve({ answers })
    }
    return { status: 204 }
  }

  function deleteSession(store: AppsStore, id: string, query: URLSearchParams): AppsResponse {
    const scope = normalizeScope({
      serverId: query.get('serverId'),
      accountId: query.get('accountId'),
      threadId: query.get('threadId'),
    })
    const row = getSession(store, id, scope)
    cancelPending(id)
    if (row.status === 'running') {
      try {
        controller().cancel({ sessionId: row.dsh_session_id })
      } catch {
        // Nothing to cancel.
      }
    }
    watchers.get(id)?.abort.abort()
    watchers.delete(id)
    store.db.prepare('DELETE FROM assistant_sessions WHERE id = ?').run(id)
    return { status: 204 }
  }

  function status(): AppsResponse {
    const ready = available()
    return {
      status: 200,
      body: {
        availability: ready ? 'ready' : 'dsh_missing',
        ...(ready ? {} : { reason: 'DSH session service is not available in this host.' }),
        dshHome: process.env.DSH_HOME?.trim() || join(homedir(), '.dsh'),
        workspaceDir,
        provider: '',
        model: '',
        providers: [],
        runtimeActive: watchers.size > 0,
        settings: {},
      },
    }
  }

  async function handle(store: AppsStore, request: AppRequest): Promise<AppsResponse> {
    settleOrphans(store)
    const { method, path, query } = request
    if (path === '/status') {
      if (method !== 'GET') throw methodNotAllowed()
      return status()
    }
    if (path === '/settings') {
      if (method !== 'PATCH') throw methodNotAllowed()
      // The session runs on DSH's own configured model, so there is nothing to store.
      asObject(request.body)
      return status()
    }
    if (path === '/sessions') {
      if (method === 'GET') {
        const accountId = query.get('accountId')?.trim()
        if (!accountId) throw badRequest('accountId is required')
        const serverId = query.get('serverId')?.trim() ?? ''
        const threadId = query.get('threadId')?.trim()
        const rows = (
          threadId
            ? store.db
                .prepare(
                  `SELECT ${SESSION_COLUMNS} FROM assistant_sessions WHERE server_id = ? AND account_id = ? AND thread_id = ? ORDER BY updated_at DESC, rowid DESC`,
                )
                .all(serverId, accountId, threadId)
            : store.db
                .prepare(
                  `SELECT ${SESSION_COLUMNS} FROM assistant_sessions WHERE server_id = ? AND account_id = ? ORDER BY updated_at DESC, rowid DESC`,
                )
                .all(serverId, accountId)
        ) as unknown as SessionRow[]
        return { status: 200, body: { sessions: rows.map(mapSession) } }
      }
      if (method === 'POST') {
        const body = asObject(request.body)
        const scope = scopeFromBody(body)
        const title = optionalString(body.title, 'title')?.trim()
        const row = await createRow(store, scope, title ? truncate(title, 60) : DEFAULT_TITLE)
        return { status: 201, body: { session: mapSession(row) } }
      }
      throw methodNotAllowed()
    }
    const match = /^\/sessions\/([^/]+)(?:\/(messages|events|stop)|\/(approvals|questions)\/([^/]+))?$/.exec(path)
    if (!match) throw notFound('not found')
    const id = decodeSegment(match[1])
    const action = match[2]
    if (!action && !match[3]) {
      if (method !== 'DELETE') throw methodNotAllowed()
      return deleteSession(store, id, query)
    }
    if (action === 'messages') {
      if (method !== 'POST') throw methodNotAllowed()
      return sendMessage(store, id, asObject(request.body))
    }
    if (action === 'events') {
      if (method !== 'GET') throw methodNotAllowed()
      return pollEvents(store, id, query)
    }
    if (action === 'stop') {
      if (method !== 'POST') throw methodNotAllowed()
      return stopSession(store, id, asObject(request.body))
    }
    if (method !== 'POST') throw methodNotAllowed()
    const requestId = decodeSegment(match[4])
    return match[3] === 'approvals'
      ? respondApproval(store, id, requestId, asObject(request.body))
      : respondQuestion(store, id, requestId, asObject(request.body))
  }

  return {
    manifest: { id: 'assistant', name: 'Assistant', version: '0.1.0' },
    migrations: MIGRATIONS,
    handle,
    dispose() {
      for (const pending of [...approvals.values()]) pending.resolve('cancelled')
      for (const pending of [...questions.values()]) pending.resolve(undefined)
      for (const watcher of watchers.values()) watcher.abort.abort()
      watchers.clear()
      for (const set of waiters.values()) for (const wake of [...set]) wake()
    },
  }
}
