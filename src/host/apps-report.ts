/**
 * The daily report app: `/v1/apps/report/reports...`.
 *
 * A report belongs to one account, one calendar day and one scope: all chats
 * of the account, one private chat, or one group chat. The panel or the
 * workplace view collects that scope's messages of the day from the hub and
 * posts them here; the Host turns them into a prompt for a fresh DSH session
 * and stores the Markdown the model returns. Generating again the same day
 * hands the previous report back to the model and asks it to update that text
 * instead of starting over.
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
  notFound,
  optionalString,
  type AppModule,
  type AppRequest,
  type AppsResponse,
  type AppsStore,
} from './apps-core.ts'

const DAY_PATTERN = /^\d{4}-\d{2}-\d{2}$/
const MAX_CHATS = 200
const MAX_MESSAGES_PER_CHAT = 400
const MAX_MESSAGES_TOTAL = 600
const MAX_MESSAGE_CHARS = 2000
const MAX_LOG_CHARS = 60_000
const MAX_PREVIOUS_CHARS = 20_000
const GENERATION_TIMEOUT_MS = 180_000

const MIGRATIONS = [
  {
    version: 1,
    sql: `CREATE TABLE report_documents (
  server_id TEXT NOT NULL,
  account_id TEXT NOT NULL,
  day TEXT NOT NULL,
  content TEXT NOT NULL,
  generation INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (server_id, account_id, day)
);`,
  },
  {
    version: 2,
    sql: `CREATE TABLE report_documents_v2 (
  server_id TEXT NOT NULL,
  account_id TEXT NOT NULL,
  thread_id TEXT NOT NULL DEFAULT '',
  thread_name TEXT NOT NULL DEFAULT '',
  day TEXT NOT NULL,
  content TEXT NOT NULL,
  generation INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (server_id, account_id, thread_id, day)
);
INSERT INTO report_documents_v2 (server_id, account_id, thread_id, thread_name, day, content, generation, created_at, updated_at)
  SELECT server_id, account_id, '', '', day, content, generation, created_at, updated_at FROM report_documents;
DROP TABLE report_documents;
ALTER TABLE report_documents_v2 RENAME TO report_documents;`,
  },
  {
    version: 3,
    sql: `ALTER TABLE report_documents ADD COLUMN kind TEXT NOT NULL DEFAULT 'all';
UPDATE report_documents SET kind = CASE
  WHEN thread_id = '' THEN 'all'
  WHEN thread_id LIKE '%@chatroom' OR thread_id LIKE '%@im.chatroom' THEN 'group'
  ELSE 'direct'
END;`,
  },
] as const

type ReportKind = 'all' | 'direct' | 'group'

interface ReportRow {
  server_id: string
  account_id: string
  thread_id: string
  thread_name: string
  kind: string
  day: string
  content: string
  generation: number
  created_at: number
  updated_at: number
}

interface DigestMessage {
  chat: string
  group: boolean
  sender: string
  self: boolean
  text: string
  at: number
}

interface Controller {
  create(request: { sessionId?: string; cwd?: string }): Promise<{ sessionId?: string }>
  prompt(request: Record<string, unknown>, signal?: AbortSignal): Promise<unknown>
  cancel(request: { sessionId: string }): unknown
  resolveAgent(sessionId: string): Promise<{ agent?: LiveAgent; error?: { message?: string } }>
  observeEvent(
    request: { address: { kind: 'session'; sessionId: string } },
    signal?: AbortSignal,
  ): AsyncIterable<{ type: 'ready' } | { type: 'event'; event: Record<string, unknown> }>
}

interface LiveAgent {
  ctx: {
    on(name: string, listener: (...args: unknown[]) => unknown): unknown
  }
}

function mapReport(row: ReportRow) {
  return {
    serverId: row.server_id,
    accountId: row.account_id,
    threadId: row.thread_id,
    threadName: row.thread_name,
    kind: row.kind === 'direct' || row.kind === 'group' ? row.kind : 'all',
    day: row.day,
    content: row.content,
    generation: Number(row.generation),
    createdAt: Number(row.created_at),
    updatedAt: Number(row.updated_at),
  }
}

function reportWorkspaceDir(): string {
  const home = process.env.DSH_HOME?.trim() || join(homedir(), '.dsh')
  return join(home, 'agent-wechat', 'report', 'workspace')
}

/** Whether a chat id names a WeChat or WeCom group chat. */
function isGroupThreadId(threadId: string): boolean {
  return threadId.endsWith('@chatroom') || threadId.endsWith('@im.chatroom')
}

function inferReportKind(threadId: string): ReportKind {
  if (!threadId) return 'all'
  return isGroupThreadId(threadId) ? 'group' : 'direct'
}

/** An explicit report kind from a request. An absent value returns undefined. */
function parseReportKind(value: unknown): ReportKind | undefined {
  if (value === undefined || value === null || value === '') return undefined
  if (value === 'all' || value === 'direct' || value === 'group') return value
  throw badRequest('kind must be all, direct or group')
}

/**
 * A report scope is an account plus an optional chat. An empty `threadId`
 * means the report covers every chat (private and group) of the account; a
 * `threadId` with its `kind` names one private or group chat. Older callers
 * that only send a `threadId` get its kind inferred from the id.
 */
function reportScope(raw: {
  serverId?: unknown
  accountId?: unknown
  threadId?: unknown
  threadName?: unknown
  kind?: unknown
}) {
  const accountId = typeof raw.accountId === 'string' ? raw.accountId.trim() : ''
  if (!accountId) throw badRequest('accountId is required')
  const serverId = typeof raw.serverId === 'string' ? raw.serverId.trim() : ''
  const threadId = typeof raw.threadId === 'string' ? raw.threadId.trim().slice(0, 160) : ''
  const threadName = typeof raw.threadName === 'string' ? raw.threadName.trim().slice(0, 120) : ''
  const kind = parseReportKind(raw.kind) ?? inferReportKind(threadId)
  if (kind === 'all' && threadId) {
    throw badRequest('a report covering all chats cannot name a threadId')
  }
  if (kind !== 'all' && !threadId) throw badRequest(`a ${kind} report needs a threadId`)
  return { serverId, accountId, threadId, threadName, kind }
}

function scopeFromQuery(query: URLSearchParams) {
  return reportScope({
    serverId: query.get('serverId'),
    accountId: query.get('accountId'),
    threadId: query.get('threadId') ?? undefined,
    kind: query.get('kind') ?? undefined,
  })
}

function optionalHour(at: number, timeZone: string | undefined): string {
  const date = new Date(at)
  if (!Number.isFinite(date.getTime())) return '--:--'
  try {
    return new Intl.DateTimeFormat('zh-CN', {
      hour: '2-digit',
      minute: '2-digit',
      hour12: false,
      ...(timeZone ? { timeZone } : {}),
    }).format(date)
  } catch {
    return `${String(date.getHours()).padStart(2, '0')}:${String(date.getMinutes()).padStart(2, '0')}`
  }
}

function validDay(day: string): boolean {
  if (!DAY_PATTERN.test(day)) return false
  const [year, month, date] = day.split('-').map(Number)
  const probe = new Date(Date.UTC(year, month - 1, date))
  return (
    probe.getUTCFullYear() === year && probe.getUTCMonth() === month - 1 && probe.getUTCDate() === date
  )
}

/** Read the digest the panel collected. Empty-text messages are skipped; everything else is clamped. */
function readDigest(body: Record<string, unknown>): DigestMessage[] {
  const chats = body.chats
  if (!Array.isArray(chats)) throw badRequest('chats must be an array')
  if (chats.length > MAX_CHATS) throw badRequest(`chats cannot exceed ${MAX_CHATS} conversations`)
  const out: DigestMessage[] = []
  for (const rawChat of chats) {
    if (typeof rawChat !== 'object' || rawChat === null || Array.isArray(rawChat)) {
      throw badRequest('chats entries must be objects')
    }
    const chat = rawChat as Record<string, unknown>
    const chatName = (optionalString(chat.name, 'chat name')?.trim() || 'chat').slice(0, 120)
    if (chat.kind !== undefined && chat.kind !== 'direct' && chat.kind !== 'group') {
      throw badRequest('chat kind must be direct or group')
    }
    const group = chat.kind === 'group'
    const messages = chat.messages
    if (!Array.isArray(messages)) throw badRequest('chat messages must be an array')
    if (messages.length > MAX_MESSAGES_PER_CHAT) {
      throw badRequest(`messages per chat cannot exceed ${MAX_MESSAGES_PER_CHAT}`)
    }
    for (const rawMessage of messages) {
      if (typeof rawMessage !== 'object' || rawMessage === null || Array.isArray(rawMessage)) {
        throw badRequest('chat messages must be objects')
      }
      const message = rawMessage as Record<string, unknown>
      const text = typeof message.text === 'string' ? message.text.trim() : ''
      if (!text) continue
      out.push({
        chat: chatName,
        group,
        sender: (typeof message.senderName === 'string' ? message.senderName.trim() : '').slice(0, 120),
        self: message.isSelf === true,
        text: text.slice(0, MAX_MESSAGE_CHARS),
        at: typeof message.at === 'number' && Number.isFinite(message.at) ? message.at : 0,
      })
    }
  }
  if (out.length === 0) throw badRequest('chats contain no messages')
  if (out.length > MAX_MESSAGES_TOTAL) {
    throw badRequest(`messages cannot exceed ${MAX_MESSAGES_TOTAL}`)
  }
  return out
}

/**
 * Render the digest as a compact chat log. When it is over budget the oldest
 * messages are dropped, so the report always works from the newest context.
 */
function buildChatLog(messages: DigestMessage[], timeZone: string | undefined): string {
  const entries = messages.map((message) => ({
    key: `${message.group ? 'group' : 'direct'}\n${message.chat}`,
    heading: message.group ? `### 群聊「${message.chat}」` : `### 与 ${message.chat} 的私聊`,
    line: `[${optionalHour(message.at, timeZone)}] ${message.self ? '我' : message.sender || message.chat}: ${message.text.replace(/\s*\n\s*/g, ' ')}`,
  }))
  const kept: typeof entries = []
  let used = 0
  for (let index = entries.length - 1; index >= 0; index--) {
    const entry = entries[index]!
    const cost = entry.line.length + entry.key.length + 8
    if (used + cost > MAX_LOG_CHARS) break
    kept.push(entry)
    used += cost
  }
  kept.reverse()
  // Group the kept messages by chat in order of first appearance, so a report
  // covering many chats does not repeat the heading each time the chat changes.
  const order: string[] = []
  const chats = new Map<string, { heading: string; lines: string[] }>()
  for (const entry of kept) {
    let chat = chats.get(entry.key)
    if (!chat) {
      chat = { heading: entry.heading, lines: [] }
      chats.set(entry.key, chat)
      order.push(entry.key)
    }
    chat.lines.push(entry.line)
  }
  const lines: string[] = []
  for (const key of order) {
    const chat = chats.get(key)!
    lines.push(chat.heading, ...chat.lines)
  }
  const omitted = entries.length - kept.length
  return `${omitted > 0 ? `（已省略较早的 ${omitted} 条消息）\n` : ''}${lines.join('\n')}`
}

function buildPrompt(
  day: string,
  messages: DigestMessage[],
  timeZone: string | undefined,
  previous: { content: string; generation: number } | null,
  report: { kind: ReportKind; name: string },
): string {
  const name = report.name || '未命名聊天'
  const parts: string[] = []
  parts.push(
    report.kind === 'all'
      ? `你是一名微信聊天日报助手。下面是 ${day} 当天所有微信聊天（包括私聊和群聊）的聊天记录。请据此生成当天的中文总日报。`
      : report.kind === 'group'
        ? `你是一名微信聊天日报助手。下面是 ${day} 当天微信群聊「${name}」的聊天记录。请据此生成这个群聊当天的中文日报。`
        : `你是一名微信聊天日报助手。下面是 ${day} 当天与「${name}」这个微信私聊会话的聊天记录（只有一对一私聊，不含群聊）。请据此生成这个私聊会话当天的中文日报。`,
  )
  const maxPoints = report.kind === 'all' ? 5 : 8
  parts.push(
    [
      '请严格按下面的 Markdown 结构输出，只写这三节，不要写其它标题、前言或解释，也不要用代码围栏：',
      '',
      '## 一句话总结',
      '（一句话，不超过 60 字，概括当天最值得关注的事）',
      '',
      '## 重点内容',
      '- （每条一句话：结论、约定、时间节点或值得记住的信息，注明相关联系人或群名）',
      '',
      '## 可能待办',
      '- [ ] （从聊天中能看出的后续事项：谁要做什么、什么时候；没有就写「无」）',
      '',
      '要求：',
      `- 简洁：重点内容最多 ${maxPoints} 条，每条一行，不要逐条复述聊天。${report.kind === 'all' ? '这是所有聊天的总日报，只挑最重要的事。' : ''}`,
      '- 可能待办只写有依据的事项，不要编造；没有就写「无」。',
      '- 只依据给出的聊天记录，忽略寒暄和没有信息量的内容。',
    ].join('\n'),
  )
  if (previous) {
    parts.push(
      `这是当天已经生成过的上一版日报（第 ${previous.generation} 次生成）：\n<previous_report>\n${previous.content.slice(0, MAX_PREVIOUS_CHARS)}\n</previous_report>`,
    )
    parts.push(
      '请基于上一版日报和下面的最新聊天记录更新它：保留仍然准确的内容，合并或改写重复的、已过时的内容，补充新出现的信息。沿用上面的三节结构，最后输出更新后的完整日报正文。',
    )
  }
  parts.push(`<chat_log day="${day}">\n${buildChatLog(messages, timeZone)}\n</chat_log>`)
  return parts.join('\n\n')
}

function assistantText(data: unknown): string {
  const message = (data as { message?: { content?: unknown } } | null | undefined)?.message
  const content = message?.content
  if (!Array.isArray(content)) return ''
  const parts: string[] = []
  for (const block of content as Array<{ type?: string; text?: string }>) {
    if (block?.type === 'text' && typeof block.text === 'string' && block.text.trim()) {
      parts.push(block.text)
    }
  }
  return parts.join('\n').trim()
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

function getReport(
  store: AppsStore,
  serverId: string,
  accountId: string,
  threadId: string,
  day: string,
) {
  return store.db
    .prepare(
      'SELECT server_id, account_id, thread_id, thread_name, kind, day, content, generation, created_at, updated_at FROM report_documents WHERE server_id = ? AND account_id = ? AND thread_id = ? AND day = ?',
    )
    .get(serverId, accountId, threadId, day) as ReportRow | undefined
}

export function createReportApp(ctx: Context): AppModule & { dispose(): void } {
  const workspaceDir = reportWorkspaceDir()
  const running = new Set<string>()
  const active = new Set<AbortController>()

  const controller = (): Controller | undefined => {
    try {
      return (ctx as unknown as { get(name: string): unknown }).get('sessionController') as
        | Controller
        | undefined
    } catch {
      return undefined
    }
  }

  const available = (): boolean => Boolean(controller())

  const attachGenerationListeners = (agent: LiveAgent): void => {
    // The report session must not run tools or ask questions. Refusing both
    // keeps the generated text limited to the digest we supplied.
    agent.ctx.on('approval/request', () => Promise.resolve('rejected'))
    agent.ctx.on('user-questions/request', () =>
      Promise.reject(new Error('daily report sessions do not ask questions')),
    )
  }

  const generate = async (prompt: string): Promise<string> => {
    const api = controller()
    if (!api) throw new ApiError('unavailable', 503, 'DSH session service is not available')
    mkdirSync(workspaceDir, { recursive: true })
    const created = await api.create({
      sessionId: `aw-report-${randomUUID()}`,
      cwd: workspaceDir,
    })
    const sessionId = created.sessionId
    if (!sessionId) throw new ApiError('unavailable', 503, 'the report session could not be created')
    const resolved = await api.resolveAgent(sessionId)
    if (!resolved?.agent) {
      throw new ApiError(
        'unavailable',
        503,
        resolved?.error?.message ?? 'the report session is unavailable',
      )
    }
    attachGenerationListeners(resolved.agent)

    const abort = new AbortController()
    active.add(abort)
    const timer = setTimeout(() => abort.abort(), GENERATION_TIMEOUT_MS)
    let failure: string | undefined
    let text = ''
    let finished = false
    try {
      for await (const frame of api.observeEvent(
        { address: { kind: 'session', sessionId } },
        abort.signal,
      )) {
        if (frame.type === 'ready') {
          try {
            await api.prompt(
              {
                requestId: randomUUID(),
                sessionId,
                mode: 'queue',
                content: [{ type: 'text', text: prompt }],
              },
              abort.signal,
            )
          } catch (error) {
            failure = errorMessage(error)
            break
          }
          continue
        }
        const event = frame.event
        if (!event || typeof event.type !== 'string') continue
        if (event.type === 'assistant/message') {
          const value = assistantText(event.data)
          if (value) text = value
        } else if (event.type === 'turn/end') {
          const reason = ((event.data ?? {}) as Record<string, unknown>).reason as
            | { kind?: string; error?: { message?: string } }
            | undefined
          if (reason?.kind === 'error') {
            failure = reason.error?.message || 'the report turn failed'
          }
          finished = true
          break
        }
      }
    } catch (error) {
      if (!failure) failure = abort.signal.aborted ? 'report generation timed out' : errorMessage(error)
    } finally {
      clearTimeout(timer)
      active.delete(abort)
      try {
        abort.abort()
      } catch {
        /* the signal was already aborted */
      }
    }

    if (failure) {
      try {
        await api.cancel({ sessionId })
      } catch {
        /* best effort */
      }
      throw new ApiError('unavailable', 503, failure)
    }
    if (!finished) throw new ApiError('unavailable', 503, 'the report session ended before the turn finished')
    if (!text.trim()) throw new ApiError('unavailable', 503, 'the model returned an empty report')
    return text.trim()
  }

  const handle = async (store: AppsStore, request: AppRequest): Promise<AppsResponse> => {
    const { method, path, query } = request

    if (path === '/status') {
      if (method !== 'GET') throw methodNotAllowed()
      return { status: 200, body: { availability: available() ? 'ready' : 'dsh_missing' } }
    }

    if (path === '/reports') {
      if (method !== 'GET') throw methodNotAllowed()
      const scope = reportScope({
        serverId: query.get('serverId'),
        accountId: query.get('accountId'),
        ...(query.has('threadId') ? { threadId: query.get('threadId') } : {}),
      })
      const kind = parseReportKind(query.get('kind'))
      const wanted = Number.parseInt(query.get('limit') ?? '60', 10)
      const limit = Number.isFinite(wanted) ? Math.min(Math.max(wanted, 1), 200) : 60
      let sql =
        'SELECT server_id, account_id, thread_id, thread_name, kind, day, content, generation, created_at, updated_at FROM report_documents WHERE server_id = ? AND account_id = ?'
      const params: Array<string | number> = [scope.serverId, scope.accountId]
      if (query.has('threadId')) {
        sql += ' AND thread_id = ?'
        params.push(scope.threadId)
      }
      if (kind) {
        sql += ' AND kind = ?'
        params.push(kind)
      }
      sql += ' ORDER BY day DESC, updated_at DESC LIMIT ?'
      params.push(limit)
      const rows = store.db.prepare(sql).all(...params) as unknown as ReportRow[]
      return { status: 200, body: { reports: rows.map(mapReport) } }
    }

    const match = /^\/reports\/([^/]+)(\/generate)?$/.exec(path)
    if (!match) throw notFound('not found')
    const day = decodeSegment(match[1]!)
    if (!validDay(day)) throw badRequest('day must be a valid YYYY-MM-DD date')

    if (!match[2]) {
      if (method !== 'GET') throw methodNotAllowed()
      const scope = scopeFromQuery(query)
      const row = getReport(store, scope.serverId, scope.accountId, scope.threadId, day)
      return { status: 200, body: { report: row ? mapReport(row) : null } }
    }

    if (method !== 'POST') throw methodNotAllowed()
    const body = asObject(request.body)
    const scope = reportScope({
      serverId: body.serverId,
      accountId: body.accountId,
      threadId: body.threadId,
      threadName: body.threadName,
      kind: body.kind,
    })
    const report = { kind: scope.kind, name: scope.threadName || scope.threadId }
    const dayInBody = optionalString(body.day, 'day')?.trim()
    if (dayInBody && dayInBody !== day) throw badRequest('day in the path and body must agree')
    const messages = readDigest(body)
    const timeZone = optionalString(body.timezone, 'timezone')?.trim() || undefined

    const key = `${scope.serverId}\n${scope.accountId}\n${scope.threadId}\n${day}`
    if (running.has(key)) throw new ApiError('conflict', 409, 'a daily report is already being generated')
    running.add(key)
    try {
      const existing = getReport(store, scope.serverId, scope.accountId, scope.threadId, day)
      const previous =
        existing && existing.content.trim()
          ? { content: existing.content, generation: Number(existing.generation) }
          : null
      const prompt = buildPrompt(day, messages, timeZone, previous, report)
      const content = await generate(prompt)
      const now = Date.now()
      if (existing) {
        store.db
          .prepare(
            'UPDATE report_documents SET content = ?, thread_name = ?, kind = ?, generation = generation + 1, updated_at = ? WHERE server_id = ? AND account_id = ? AND thread_id = ? AND day = ?',
          )
          .run(content, scope.threadName, scope.kind, now, scope.serverId, scope.accountId, scope.threadId, day)
      } else {
        store.db
          .prepare(
            'INSERT INTO report_documents (server_id, account_id, thread_id, thread_name, kind, day, content, generation, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, 1, ?, ?)',
          )
          .run(scope.serverId, scope.accountId, scope.threadId, scope.threadName, scope.kind, day, content, now, now)
      }
      const saved = getReport(store, scope.serverId, scope.accountId, scope.threadId, day)
      if (!saved) throw new ApiError('internal_error', 500, 'the report was not saved')
      return { status: 200, body: { report: mapReport(saved) } }
    } finally {
      running.delete(key)
    }
  }

  return {
    manifest: {
      id: 'report',
      name: 'Daily report',
      version: '1.0.0',
      description: 'Daily summaries built from private chats and group chats.',
    },
    migrations: [...MIGRATIONS],
    handle,
    dispose: () => {
      for (const abort of active) abort.abort()
      active.clear()
    },
  }
}
