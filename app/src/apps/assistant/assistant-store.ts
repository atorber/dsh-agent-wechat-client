import type { AppsClient } from "../client.ts";
import type { AppScope, ChatContextMessage } from "../types.ts";
import type {
  ApprovalOutcome,
  AskUserQuestionAnswerItem,
  AssistantRuntimeStatus,
  AssistantSession,
  AssistantThreadState,
  AssistantTimelineEvent,
  QuotedChatMessage,
} from "./assistant-types.ts";

const POLL_WAIT_MS = 15_000;
const EMPTY_SESSIONS: AssistantSession[] = [];
const EMPTY_EVENTS: AssistantTimelineEvent[] = [];
const EMPTY_RESOLVING: string[] = [];

const IDLE_THREAD_STATE: AssistantThreadState = {
  status: "idle",
  error: null,
  sessions: EMPTY_SESSIONS,
  activeSessionId: null,
  events: EMPTY_EVENTS,
  latestSeq: 0,
  stagedQuote: null,
  attachChatContext: true,
  sending: false,
  stopping: false,
  resolvingRequestIds: EMPTY_RESOLVING,
};

export type AssistantStoreSnapshot = {
  runtime: AssistantRuntimeStatus | null;
  runtimeStatus: "idle" | "loading" | "ready" | "error";
  runtimeError: string | null;
  threads: Record<string, AssistantThreadState>;
};

let snapshot: AssistantStoreSnapshot = {
  runtime: null,
  runtimeStatus: "idle",
  runtimeError: null,
  threads: {},
};

const listeners = new Set<() => void>();
const pollTokens = new Map<string, { cancelled: boolean }>();

function emit(): void {
  for (const listener of listeners) listener();
}

function scopeKey(scope: AppScope): string {
  return `${scope.serverId}:${scope.accountId}:${scope.threadId}`;
}

function scopeQuery(scope: AppScope): string {
  return new URLSearchParams({
    serverId: scope.serverId,
    accountId: scope.accountId,
    threadId: scope.threadId,
  }).toString();
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function updateThread(key: string, patch: Partial<AssistantThreadState>): void {
  const current = snapshot.threads[key] ?? IDLE_THREAD_STATE;
  snapshot = {
    ...snapshot,
    threads: {
      ...snapshot.threads,
      [key]: { ...current, ...patch },
    },
  };
  emit();
}

function mergeEvents(existing: AssistantTimelineEvent[], incoming: AssistantTimelineEvent[]): AssistantTimelineEvent[] {
  if (incoming.length === 0) return existing;
  const bySeq = new Map<number, AssistantTimelineEvent>();
  for (const event of existing) bySeq.set(event.seq, event);
  for (const event of incoming) bySeq.set(event.seq, event);
  return [...bySeq.values()].sort((a, b) => a.seq - b.seq);
}

function upsertSession(list: AssistantSession[], updated: AssistantSession): AssistantSession[] {
  const exists = list.some((item) => item.id === updated.id);
  return exists ? list.map((item) => (item.id === updated.id ? updated : item)) : [updated, ...list];
}

function stopPollKey(key: string): void {
  const active = pollTokens.get(key);
  if (active) {
    active.cancelled = true;
    pollTokens.delete(key);
  }
}

async function runPollLoop(client: AppsClient, scope: AppScope, sessionId: string, token: { cancelled: boolean }): Promise<void> {
  const key = scopeKey(scope);
  while (!token.cancelled) {
    const current = snapshot.threads[key];
    if (!current || current.activeSessionId !== sessionId) break;
    const afterSeq = current.latestSeq;
    const params = new URLSearchParams({
      serverId: scope.serverId,
      accountId: scope.accountId,
      threadId: scope.threadId,
      afterSeq: String(afterSeq),
      waitMs: String(POLL_WAIT_MS),
    });
    try {
      const res = await client.request<{
        session: AssistantSession;
        events: AssistantTimelineEvent[];
        latestSeq: number;
      }>("GET", `/v1/apps/assistant/sessions/${encodeURIComponent(sessionId)}/events?${params.toString()}`);
      if (token.cancelled) break;
      const latest = snapshot.threads[key];
      if (!latest || latest.activeSessionId !== sessionId) break;
      const merged = mergeEvents(latest.events, res.events);
      const nextSeq = Math.max(latest.latestSeq, res.latestSeq, merged.at(-1)?.seq ?? 0);
      updateThread(key, {
        sessions: upsertSession(latest.sessions, res.session),
        events: merged,
        latestSeq: nextSeq,
        error: null,
      });
      if (res.session.status !== "running") break;
    } catch (err) {
      if (token.cancelled) break;
      updateThread(key, { error: errorMessage(err) });
      break;
    }
  }
  if (pollTokens.get(key) === token) {
    pollTokens.delete(key);
  }
}

function ensurePolling(client: AppsClient, scope: AppScope, sessionId: string): void {
  const key = scopeKey(scope);
  stopPollKey(key);
  const token = { cancelled: false };
  pollTokens.set(key, token);
  void runPollLoop(client, scope, sessionId, token);
}

/**
 * In-memory external store for the DSH AI Assistant side panel app.
 * Never persists conversation state to `localStorage`.
 */
export const assistantStore = {
  subscribe(listener: () => void): () => void {
    listeners.add(listener);
    return () => listeners.delete(listener);
  },

  snapshot(): AssistantStoreSnapshot {
    return snapshot;
  },

  forScope(current: AssistantStoreSnapshot, scope: AppScope): AssistantThreadState {
    return current.threads[scopeKey(scope)] ?? IDLE_THREAD_STATE;
  },

  stopPolling(scope: AppScope): void {
    stopPollKey(scopeKey(scope));
  },

  async loadStatus(client: AppsClient): Promise<void> {
    snapshot = { ...snapshot, runtimeStatus: "loading", runtimeError: null };
    emit();
    try {
      const runtime = await client.request<AssistantRuntimeStatus>("GET", "/v1/apps/assistant/status");
      snapshot = { ...snapshot, runtime, runtimeStatus: "ready", runtimeError: null };
      emit();
    } catch (err) {
      snapshot = { ...snapshot, runtimeStatus: "error", runtimeError: errorMessage(err) };
      emit();
    }
  },

  async updateModel(client: AppsClient, provider: string, model: string): Promise<void> {
    const runtime = await client.request<AssistantRuntimeStatus>("PATCH", "/v1/apps/assistant/settings", {
      provider,
      model,
    });
    snapshot = { ...snapshot, runtime, runtimeStatus: "ready", runtimeError: null };
    emit();
  },

  async loadScope(client: AppsClient, scope: AppScope, force = false): Promise<void> {
    const key = scopeKey(scope);
    const current = snapshot.threads[key] ?? IDLE_THREAD_STATE;
    if (!force && current.status === "ready") {
      const active = current.sessions.find((s) => s.id === current.activeSessionId);
      if (active?.status === "running") ensurePolling(client, scope, active.id);
      return;
    }
    updateThread(key, { status: "loading", error: null });
    try {
      const res = await client.request<{ sessions: AssistantSession[] }>("GET", `/v1/apps/assistant/sessions?${scopeQuery(scope)}`);
      const latest = snapshot.threads[key] ?? IDLE_THREAD_STATE;
      const keepActive = latest.activeSessionId && res.sessions.some((s) => s.id === latest.activeSessionId);
      const activeSessionId = keepActive ? latest.activeSessionId : (res.sessions[0]?.id ?? null);
      updateThread(key, {
        status: "ready",
        error: null,
        sessions: res.sessions,
        activeSessionId,
        events: activeSessionId && activeSessionId === latest.activeSessionId ? latest.events : EMPTY_EVENTS,
        latestSeq: activeSessionId && activeSessionId === latest.activeSessionId ? latest.latestSeq : 0,
      });
      if (activeSessionId) {
        await this.loadSessionEvents(client, scope, activeSessionId);
      }
    } catch (err) {
      updateThread(key, { status: "error", error: errorMessage(err) });
    }
  },

  async loadSessionEvents(client: AppsClient, scope: AppScope, sessionId: string): Promise<void> {
    const key = scopeKey(scope);
    const params = new URLSearchParams({
      serverId: scope.serverId,
      accountId: scope.accountId,
      threadId: scope.threadId,
      afterSeq: "0",
      waitMs: "0",
    });
    const res = await client.request<{
      session: AssistantSession;
      events: AssistantTimelineEvent[];
      latestSeq: number;
    }>("GET", `/v1/apps/assistant/sessions/${encodeURIComponent(sessionId)}/events?${params.toString()}`);
    const latest = snapshot.threads[key] ?? IDLE_THREAD_STATE;
    if (latest.activeSessionId !== sessionId) return;
    updateThread(key, {
      sessions: upsertSession(latest.sessions, res.session),
      events: res.events,
      latestSeq: Math.max(res.latestSeq, res.events.at(-1)?.seq ?? 0),
      error: null,
    });
    if (res.session.status === "running") {
      ensurePolling(client, scope, sessionId);
    } else {
      stopPollKey(key);
    }
  },

  async createSession(client: AppsClient, scope: AppScope, title?: string): Promise<AssistantSession> {
    const key = scopeKey(scope);
    stopPollKey(key);
    const res = await client.request<{ session: AssistantSession }>("POST", "/v1/apps/assistant/sessions", {
      serverId: scope.serverId,
      accountId: scope.accountId,
      threadId: scope.threadId,
      ...(title ? { title } : {}),
    });
    const latest = snapshot.threads[key] ?? IDLE_THREAD_STATE;
    updateThread(key, {
      status: "ready",
      error: null,
      sessions: [res.session, ...latest.sessions],
      activeSessionId: res.session.id,
      events: EMPTY_EVENTS,
      latestSeq: 0,
    });
    return res.session;
  },

  async selectSession(client: AppsClient, scope: AppScope, sessionId: string): Promise<void> {
    const key = scopeKey(scope);
    stopPollKey(key);
    updateThread(key, {
      activeSessionId: sessionId,
      events: EMPTY_EVENTS,
      latestSeq: 0,
      error: null,
    });
    try {
      await this.loadSessionEvents(client, scope, sessionId);
    } catch (err) {
      updateThread(key, { error: errorMessage(err) });
    }
  },

  async deleteSession(client: AppsClient, scope: AppScope, sessionId: string): Promise<void> {
    const key = scopeKey(scope);
    stopPollKey(key);
    try {
      await client.request<void>("DELETE", `/v1/apps/assistant/sessions/${encodeURIComponent(sessionId)}?${scopeQuery(scope)}`);
      const latest = snapshot.threads[key] ?? IDLE_THREAD_STATE;
      const sessions = latest.sessions.filter((s) => s.id !== sessionId);
      const nextId = latest.activeSessionId === sessionId ? (sessions[0]?.id ?? null) : latest.activeSessionId;
      updateThread(key, {
        sessions,
        activeSessionId: nextId,
        events: nextId === latest.activeSessionId ? latest.events : EMPTY_EVENTS,
        latestSeq: nextId === latest.activeSessionId ? latest.latestSeq : 0,
        error: null,
      });
      if (nextId && nextId !== latest.activeSessionId) {
        await this.loadSessionEvents(client, scope, nextId);
      }
    } catch (err) {
      updateThread(key, { error: errorMessage(err) });
    }
  },

  stageQuote(scope: AppScope, quote: QuotedChatMessage): void {
    updateThread(scopeKey(scope), { stagedQuote: quote });
  },

  clearQuote(scope: AppScope): void {
    updateThread(scopeKey(scope), { stagedQuote: null });
  },

  setAttachChatContext(scope: AppScope, attach: boolean): void {
    updateThread(scopeKey(scope), { attachChatContext: attach });
  },

  async sendPrompt(
    client: AppsClient,
    scope: AppScope,
    rawText: string,
    chatContext?: ChatContextMessage[],
    title?: string,
  ): Promise<boolean> {
    const text = rawText.trim();
    if (!text) return false;
    const key = scopeKey(scope);
    const current = snapshot.threads[key] ?? IDLE_THREAD_STATE;
    if (current.sending) return false;

    updateThread(key, { sending: true, error: null });
    try {
      let sessionId = current.activeSessionId;
      if (!sessionId) {
        const created = await this.createSession(client, scope, title);
        sessionId = created.id;
      }
      const quote = snapshot.threads[key]?.stagedQuote ?? null;
      const attach = snapshot.threads[key]?.attachChatContext ?? false;
      const res = await client.request<{
        session: AssistantSession;
        event: AssistantTimelineEvent;
      }>("POST", `/v1/apps/assistant/sessions/${encodeURIComponent(sessionId)}/messages`, {
        serverId: scope.serverId,
        accountId: scope.accountId,
        threadId: scope.threadId,
        text,
        ...(quote ? { quotedMessage: quote } : {}),
        ...(attach && chatContext?.length ? { chatContext } : {}),
      });
      const latest = snapshot.threads[key] ?? IDLE_THREAD_STATE;
      const events = mergeEvents(latest.events, [res.event]);
      updateThread(key, {
        status: "ready",
        sending: false,
        stagedQuote: null,
        sessions: upsertSession(latest.sessions, res.session),
        events,
        latestSeq: Math.max(latest.latestSeq, res.event.seq),
        error: null,
      });
      ensurePolling(client, scope, sessionId);
      return true;
    } catch (err) {
      updateThread(key, { sending: false, error: errorMessage(err) });
      return false;
    }
  },

  async stopTurn(client: AppsClient, scope: AppScope): Promise<void> {
    const key = scopeKey(scope);
    const current = snapshot.threads[key] ?? IDLE_THREAD_STATE;
    const sessionId = current.activeSessionId;
    if (!sessionId || current.stopping) return;
    stopPollKey(key);
    updateThread(key, { stopping: true, error: null });
    try {
      const res = await client.request<{ session: AssistantSession }>("POST", `/v1/apps/assistant/sessions/${encodeURIComponent(sessionId)}/stop`, {
        serverId: scope.serverId,
        accountId: scope.accountId,
        threadId: scope.threadId,
      });
      const latest = snapshot.threads[key] ?? IDLE_THREAD_STATE;
      updateThread(key, {
        stopping: false,
        sessions: upsertSession(latest.sessions, res.session),
      });
      await this.loadSessionEvents(client, scope, sessionId);
    } catch (err) {
      updateThread(key, { stopping: false, error: errorMessage(err) });
    }
  },

  async respondApproval(client: AppsClient, scope: AppScope, requestId: string, outcome: ApprovalOutcome): Promise<void> {
    const key = scopeKey(scope);
    const current = snapshot.threads[key] ?? IDLE_THREAD_STATE;
    const sessionId = current.activeSessionId;
    if (!sessionId) return;
    updateThread(key, {
      resolvingRequestIds: [...current.resolvingRequestIds, requestId],
      error: null,
    });
    try {
      await client.request<void>("POST", `/v1/apps/assistant/sessions/${encodeURIComponent(sessionId)}/approvals/${encodeURIComponent(requestId)}`, {
        serverId: scope.serverId,
        accountId: scope.accountId,
        threadId: scope.threadId,
        outcome,
      });
      ensurePolling(client, scope, sessionId);
    } catch (err) {
      updateThread(key, { error: errorMessage(err) });
    } finally {
      const latest = snapshot.threads[key] ?? IDLE_THREAD_STATE;
      updateThread(key, {
        resolvingRequestIds: latest.resolvingRequestIds.filter((id) => id !== requestId),
      });
    }
  },

  async respondQuestion(
    client: AppsClient,
    scope: AppScope,
    requestId: string,
    payload: { cancelled: boolean; answers?: AskUserQuestionAnswerItem[] },
  ): Promise<void> {
    const key = scopeKey(scope);
    const current = snapshot.threads[key] ?? IDLE_THREAD_STATE;
    const sessionId = current.activeSessionId;
    if (!sessionId) return;
    updateThread(key, {
      resolvingRequestIds: [...current.resolvingRequestIds, requestId],
      error: null,
    });
    try {
      await client.request<void>("POST", `/v1/apps/assistant/sessions/${encodeURIComponent(sessionId)}/questions/${encodeURIComponent(requestId)}`, {
        serverId: scope.serverId,
        accountId: scope.accountId,
        threadId: scope.threadId,
        ...payload,
      });
      ensurePolling(client, scope, sessionId);
    } catch (err) {
      updateThread(key, { error: errorMessage(err) });
    } finally {
      const latest = snapshot.threads[key] ?? IDLE_THREAD_STATE;
      updateThread(key, {
        resolvingRequestIds: latest.resolvingRequestIds.filter((id) => id !== requestId),
      });
    }
  },
};
