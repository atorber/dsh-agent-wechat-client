/**
 * Shared pieces of the plugin's apps service: its JSON error shape, the SQLite
 * store with per-app migrations, and the helpers app modules validate input
 * with.
 *
 * This is the Host-side counterpart of the desktop `apps-service` crate,
 * reimplemented on `node:sqlite` so the panel needs no second process.
 */
import { mkdirSync } from 'node:fs'
import { dirname } from 'node:path'
import { DatabaseSync } from 'node:sqlite'

/** Error codes the panel's apps client understands. */
export type ApiErrorCode = 'bad_request' | 'unauthorized' | 'not_found' | 'internal_error' | 'unavailable' | 'conflict' | 'unknown'

/** An error that maps onto the service's `{"error":{"code","message"}}` body. */
export class ApiError extends Error {
  constructor(readonly code: ApiErrorCode, readonly status: number, message: string) {
    super(message)
    this.name = 'ApiError'
  }
}

export function badRequest(message: string): ApiError {
  return new ApiError('bad_request', 400, message)
}

export function notFound(message: string): ApiError {
  return new ApiError('not_found', 404, message)
}

export function methodNotAllowed(): ApiError {
  return new ApiError('unknown', 405, 'method not allowed')
}

/** A response without a `body` is sent as `204` with no content. */
export interface AppsResponse {
  status: number
  body?: unknown
}

export interface Migration {
  version: number
  sql: string
}

export interface AppManifest {
  id: string
  name: string
  version: string
}

export interface AppRequest {
  method: string
  /** Path below the app's mount point, such as `/items/abc`. */
  path: string
  query: URLSearchParams
  /** Parsed JSON body, or `undefined` when the request carried none. */
  body: unknown
}

/** One app served under `/v1/apps/<manifest.id>`. */
export interface AppModule {
  manifest: AppManifest
  migrations: readonly Migration[]
  handle(store: AppsStore, request: AppRequest): AppsResponse | Promise<AppsResponse>
}

/**
 * The apps database. One SQLite file holds every app's tables; each app's
 * applied migrations are tracked separately in `app_migrations`.
 */
export class AppsStore {
  readonly db: DatabaseSync

  constructor(path: string) {
    mkdirSync(dirname(path), { recursive: true })
    this.db = new DatabaseSync(path)
    this.db.exec('PRAGMA journal_mode = WAL')
    this.db.exec('PRAGMA foreign_keys = ON')
    this.db.exec('PRAGMA busy_timeout = 5000')
    this.db.exec(`CREATE TABLE IF NOT EXISTS app_migrations (
  app_id TEXT NOT NULL,
  version INTEGER NOT NULL,
  applied_at INTEGER NOT NULL,
  PRIMARY KEY (app_id, version)
)`)
  }

  /** Apply the migrations an app has not run yet, in version order. */
  migrate(appId: string, migrations: readonly Migration[]): void {
    const applied = this.db
      .prepare('SELECT version FROM app_migrations WHERE app_id = ?')
      .all(appId)
      .map((row) => Number(row.version))
    const record = this.db.prepare('INSERT INTO app_migrations (app_id, version, applied_at) VALUES (?, ?, ?)')
    for (const migration of [...migrations].sort((a, b) => a.version - b.version)) {
      if (applied.includes(migration.version)) continue
      this.db.exec('BEGIN')
      try {
        this.db.exec(migration.sql)
        record.run(appId, migration.version, Date.now())
        this.db.exec('COMMIT')
      } catch (error) {
        this.db.exec('ROLLBACK')
        throw error
      }
    }
  }

  close(): void {
    this.db.close()
  }
}

/** The WeChat thread an item belongs to; every row is keyed by it. */
export interface Scope {
  serverId: string
  accountId: string
  threadId: string
}

/** A scope for reads, where one account may list every thread at once. */
export interface ListScope {
  serverId: string
  accountId: string
  threadId?: string
}

function trimmed(value: unknown): string | undefined {
  return typeof value === 'string' ? value.trim() : undefined
}

/** Trim a scope and require the two fields rows are keyed by. */
export function normalizeScope(raw: Record<string, unknown>): Scope {
  const accountId = trimmed(raw.accountId)
  if (!accountId) throw badRequest('accountId is required')
  const threadId = trimmed(raw.threadId)
  if (!threadId) throw badRequest('threadId is required')
  return { serverId: trimmed(raw.serverId) ?? '', accountId, threadId }
}

/** Read the scope of a write from a query string. */
export function scopeFromQuery(query: URLSearchParams): Scope {
  return normalizeScope({
    serverId: query.get('serverId'),
    accountId: query.get('accountId'),
    threadId: query.get('threadId'),
  })
}

/** Read the scope of a listing, where the thread may be left out. */
export function listScope(query: URLSearchParams): ListScope {
  const accountId = query.get('accountId')?.trim()
  if (!accountId) throw badRequest('accountId is required')
  const threadId = query.get('threadId')?.trim()
  return { serverId: query.get('serverId')?.trim() ?? '', accountId, threadId: threadId || undefined }
}

export function asObject(body: unknown): Record<string, unknown> {
  if (typeof body !== 'object' || body === null || Array.isArray(body)) {
    throw badRequest('request body must be a JSON object')
  }
  return body as Record<string, unknown>
}

export function optionalString(value: unknown, field: string): string | undefined {
  if (value === undefined || value === null) return undefined
  if (typeof value !== 'string') throw badRequest(`${field} must be a string`)
  return value
}

export function optionalBoolean(value: unknown, field: string): boolean | undefined {
  if (value === undefined || value === null) return undefined
  if (typeof value !== 'boolean') throw badRequest(`${field} must be a boolean`)
  return value
}

/** Trim an optional field, treating the empty string as absent. */
export function normalizeOptional(value: string | undefined): string | undefined {
  const text = value?.trim()
  return text ? text : undefined
}

/** Percent-decode one path segment. */
export function decodeSegment(segment: string): string {
  try {
    return decodeURIComponent(segment)
  } catch {
    throw badRequest('malformed path')
  }
}
