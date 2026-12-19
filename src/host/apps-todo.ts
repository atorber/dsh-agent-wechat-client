/**
 * The todo app: `/v1/apps/todo/items...`, backed by the `todo_items` table.
 *
 * Behaviour follows the desktop `apps-service` crate's todo module: the same
 * routes, the same validation messages and the same JSON item shape.
 */
import { randomUUID } from 'node:crypto'

import {
  asObject,
  badRequest,
  decodeSegment,
  listScope,
  methodNotAllowed,
  normalizeOptional,
  normalizeScope,
  notFound,
  optionalBoolean,
  optionalString,
  scopeFromQuery,
  type AppModule,
  type AppRequest,
  type AppsResponse,
  type AppsStore,
  type ListScope,
  type Scope,
} from './apps-core.ts'

const MAX_TEXT_LENGTH = 2000

const COLUMNS =
  'id, server_id, account_id, thread_id, text, completed, source_message_id, source_sender_name, created_at, updated_at'

const MIGRATIONS = [
  {
    version: 1,
    sql: `CREATE TABLE IF NOT EXISTS todo_items (
  id TEXT PRIMARY KEY,
  server_id TEXT NOT NULL DEFAULT '',
  account_id TEXT NOT NULL,
  thread_id TEXT NOT NULL,
  text TEXT NOT NULL,
  completed INTEGER NOT NULL DEFAULT 0,
  source_message_id TEXT,
  source_sender_name TEXT,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_todo_items_scope_created
  ON todo_items (server_id, account_id, thread_id, created_at DESC);
CREATE UNIQUE INDEX IF NOT EXISTS idx_todo_items_source_message
  ON todo_items (server_id, account_id, thread_id, source_message_id)
  WHERE source_message_id IS NOT NULL;`,
  },
] as const

/** An item as the panel receives it. */
export interface TodoItem {
  id: string
  serverId: string
  accountId: string
  threadId: string
  text: string
  completed: boolean
  sourceMessageId?: string
  sourceSenderName?: string
  createdAt: number
  updatedAt: number
}

/** An item as SQLite returns it. */
interface TodoRow {
  id: string
  server_id: string
  account_id: string
  thread_id: string
  text: string
  completed: number
  source_message_id: string | null
  source_sender_name: string | null
  created_at: number
  updated_at: number
}

function mapRow(row: TodoRow): TodoItem {
  const item: TodoItem = {
    id: row.id,
    serverId: row.server_id,
    accountId: row.account_id,
    threadId: row.thread_id,
    text: row.text,
    completed: row.completed !== 0,
    createdAt: Number(row.created_at),
    updatedAt: Number(row.updated_at),
  }
  if (row.source_message_id !== null) item.sourceMessageId = row.source_message_id
  if (row.source_sender_name !== null) item.sourceSenderName = row.source_sender_name
  return item
}

/** Trim the text of an item, rejecting an empty or over-long value. */
function readText(value: unknown, emptyMessage: string): string {
  const text = optionalString(value, 'text')?.trim()
  if (!text) throw badRequest(emptyMessage)
  if (Array.from(text).length > MAX_TEXT_LENGTH) throw badRequest(`text exceeds ${MAX_TEXT_LENGTH} characters`)
  return text
}

function findItem(store: AppsStore, id: string, scope: Scope): TodoItem | undefined {
  const row = store.db
    .prepare(`SELECT ${COLUMNS} FROM todo_items WHERE id = ? AND server_id = ? AND account_id = ? AND thread_id = ?`)
    .get(id, scope.serverId, scope.accountId, scope.threadId) as unknown as TodoRow | undefined
  return row ? mapRow(row) : undefined
}

function findBySourceMessage(store: AppsStore, scope: Scope, sourceMessageId: string): TodoItem | undefined {
  const row = store.db
    .prepare(`SELECT ${COLUMNS} FROM todo_items WHERE server_id = ? AND account_id = ? AND thread_id = ? AND source_message_id = ?`)
    .get(scope.serverId, scope.accountId, scope.threadId, sourceMessageId) as unknown as TodoRow | undefined
  return row ? mapRow(row) : undefined
}

function listItems(store: AppsStore, query: URLSearchParams): AppsResponse {
  const scope: ListScope = listScope(query)
  const rows =
    scope.threadId === undefined
      ? store.db
          .prepare(`SELECT ${COLUMNS} FROM todo_items WHERE server_id = ? AND account_id = ? ORDER BY created_at DESC, rowid DESC`)
          .all(scope.serverId, scope.accountId)
      : store.db
          .prepare(`SELECT ${COLUMNS} FROM todo_items WHERE server_id = ? AND account_id = ? AND thread_id = ? ORDER BY created_at DESC, rowid DESC`)
          .all(scope.serverId, scope.accountId, scope.threadId)
  return { status: 200, body: { items: (rows as unknown as TodoRow[]).map(mapRow) } }
}

function createItem(store: AppsStore, body: unknown): AppsResponse {
  const input = asObject(body)
  const scope = normalizeScope(input)
  const text = readText(input.text, 'text is required')
  const sourceMessageId = normalizeOptional(optionalString(input.sourceMessageId, 'sourceMessageId'))
  const sourceSenderName = normalizeOptional(optionalString(input.sourceSenderName, 'sourceSenderName'))
  if (sourceMessageId) {
    const existing = findBySourceMessage(store, scope, sourceMessageId)
    if (existing) return { status: 200, body: { item: existing, alreadyExists: true } }
  }
  const now = Date.now()
  const item: TodoItem = {
    id: randomUUID(),
    serverId: scope.serverId,
    accountId: scope.accountId,
    threadId: scope.threadId,
    text,
    completed: false,
    createdAt: now,
    updatedAt: now,
  }
  if (sourceMessageId) item.sourceMessageId = sourceMessageId
  if (sourceSenderName) item.sourceSenderName = sourceSenderName
  store.db
    .prepare(`INSERT INTO todo_items (${COLUMNS}) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
    .run(
      item.id,
      item.serverId,
      item.accountId,
      item.threadId,
      item.text,
      0,
      item.sourceMessageId ?? null,
      item.sourceSenderName ?? null,
      now,
      now,
    )
  return { status: 201, body: { item, alreadyExists: false } }
}

function updateItem(store: AppsStore, id: string, body: unknown): AppsResponse {
  const input = asObject(body)
  const scope = normalizeScope(input)
  const completed = optionalBoolean(input.completed, 'completed')
  const hasText = input.text !== undefined && input.text !== null
  if (completed === undefined && !hasText) throw badRequest('completed or text is required')
  const text = hasText ? readText(input.text, 'text cannot be empty') : undefined
  const current = findItem(store, id, scope)
  if (!current) throw notFound('todo not found')
  const next: TodoItem = {
    ...current,
    text: text ?? current.text,
    completed: completed ?? current.completed,
    updatedAt: Date.now(),
  }
  store.db
    .prepare('UPDATE todo_items SET text = ?, completed = ?, updated_at = ? WHERE id = ? AND server_id = ? AND account_id = ? AND thread_id = ?')
    .run(next.text, next.completed ? 1 : 0, next.updatedAt, id, scope.serverId, scope.accountId, scope.threadId)
  return { status: 200, body: { item: next } }
}

function deleteItem(store: AppsStore, id: string, query: URLSearchParams): AppsResponse {
  const scope = scopeFromQuery(query)
  const result = store.db
    .prepare('DELETE FROM todo_items WHERE id = ? AND server_id = ? AND account_id = ? AND thread_id = ?')
    .run(id, scope.serverId, scope.accountId, scope.threadId)
  if (Number(result.changes) === 0) throw notFound('todo not found')
  return { status: 204 }
}

function clearCompleted(store: AppsStore, query: URLSearchParams): AppsResponse {
  const scope = scopeFromQuery(query)
  const result = store.db
    .prepare('DELETE FROM todo_items WHERE server_id = ? AND account_id = ? AND thread_id = ? AND completed = 1')
    .run(scope.serverId, scope.accountId, scope.threadId)
  return { status: 200, body: { deleted: Number(result.changes) } }
}

function handle(store: AppsStore, request: AppRequest): AppsResponse {
  const segments = request.path.split('/').filter(Boolean).map(decodeSegment)
  if (segments[0] !== 'items' || segments.length > 2) throw notFound('not found')
  const id = segments[1]
  if (id === undefined) {
    if (request.method === 'GET') return listItems(store, request.query)
    if (request.method === 'POST') return createItem(store, request.body)
    throw methodNotAllowed()
  }
  if (id === 'completed') {
    if (request.method !== 'DELETE') throw methodNotAllowed()
    return clearCompleted(store, request.query)
  }
  if (request.method === 'PATCH') return updateItem(store, id, request.body)
  if (request.method === 'DELETE') return deleteItem(store, id, request.query)
  throw methodNotAllowed()
}

export const todoApp: AppModule = {
  manifest: { id: 'todo', name: 'Todo', version: '0.1.0' },
  migrations: MIGRATIONS,
  handle,
}
