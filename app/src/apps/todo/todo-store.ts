import type { AppsClient } from "../client.ts";
import type { AppScope } from "../types.ts";

export type TodoItem = {
  id: string;
  serverId: string;
  accountId: string;
  threadId: string;
  text: string;
  completed: boolean;
  sourceMessageId?: string;
  sourceSenderName?: string;
  createdAt: number;
  updatedAt: number;
};

export type TodoThreadState = {
  status: "idle" | "loading" | "ready" | "error";
  error: string | null;
  items: TodoItem[];
};

export type AddTodoResult = {
  item: TodoItem;
  alreadyExists: boolean;
};

const EMPTY_ITEMS: TodoItem[] = [];
const IDLE_STATE: TodoThreadState = {
  status: "idle",
  error: null,
  items: EMPTY_ITEMS,
};

function scopeKey(scope: AppScope): string {
  return `${scope.serverId}:${scope.accountId}:${scope.threadId}`;
}

function scopeQuery(scope: AppScope): string {
  const params = new URLSearchParams({
    serverId: scope.serverId,
    accountId: scope.accountId,
    threadId: scope.threadId,
  });
  return params.toString();
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

let state: Record<string, TodoThreadState> = {};
const listeners = new Set<() => void>();
const inFlightLoads = new Map<string, Promise<void>>();

function emit(): void {
  for (const listener of listeners) listener();
}

function setThreadState(key: string, next: TodoThreadState): void {
  state = { ...state, [key]: next };
  emit();
}

/**
 * In-memory cache backed by the standalone `apps-service` Todo API.
 * Never persists to `localStorage`.
 */
export const todoStore = {
  subscribe(listener: () => void): () => void {
    listeners.add(listener);
    return () => listeners.delete(listener);
  },

  snapshot(): Record<string, TodoThreadState> {
    return state;
  },

  forScope(map: Record<string, TodoThreadState>, scope: AppScope): TodoThreadState {
    return map[scopeKey(scope)] ?? IDLE_STATE;
  },

  async load(client: AppsClient, scope: AppScope, force = false): Promise<void> {
    const key = scopeKey(scope);
    const current = state[key];
    if (!force && current?.status === "ready") return;
    const pending = inFlightLoads.get(key);
    if (pending) return pending;

    setThreadState(key, {
      status: "loading",
      error: null,
      items: current?.items ?? EMPTY_ITEMS,
    });

    const work = client
      .request<{ items: TodoItem[] }>("GET", `/v1/apps/todo/items?${scopeQuery(scope)}`)
      .then((res) => {
        setThreadState(key, {
          status: "ready",
          error: null,
          items: res.items,
        });
      })
      .catch((err) => {
        setThreadState(key, {
          status: "error",
          error: errorMessage(err),
          items: state[key]?.items ?? EMPTY_ITEMS,
        });
      })
      .finally(() => {
        inFlightLoads.delete(key);
      });

    inFlightLoads.set(key, work);
    return work;
  },

  async add(client: AppsClient, scope: AppScope, text: string, source?: { messageId?: string; senderName?: string }): Promise<AddTodoResult> {
    const trimmed = text.trim();
    const res = await client.request<AddTodoResult>("POST", "/v1/apps/todo/items", {
      serverId: scope.serverId,
      accountId: scope.accountId,
      threadId: scope.threadId,
      text: trimmed,
      ...(source?.messageId ? { sourceMessageId: source.messageId } : {}),
      ...(source?.senderName ? { sourceSenderName: source.senderName } : {}),
    });

    const key = scopeKey(scope);
    const current = state[key] ?? IDLE_STATE;
    const exists = current.items.some((item) => item.id === res.item.id);
    setThreadState(key, {
      status: "ready",
      error: null,
      items: exists ? current.items.map((item) => (item.id === res.item.id ? res.item : item)) : [res.item, ...current.items],
    });
    return res;
  },

  async toggle(client: AppsClient, scope: AppScope, id: string, nextCompleted: boolean): Promise<void> {
    const key = scopeKey(scope);
    const prev = state[key] ?? IDLE_STATE;
    setThreadState(key, {
      ...prev,
      error: null,
      items: prev.items.map((item) => (item.id === id ? { ...item, completed: nextCompleted } : item)),
    });
    try {
      const res = await client.request<{ item: TodoItem }>("PATCH", `/v1/apps/todo/items/${encodeURIComponent(id)}`, {
        serverId: scope.serverId,
        accountId: scope.accountId,
        threadId: scope.threadId,
        completed: nextCompleted,
      });
      const latest = state[key] ?? IDLE_STATE;
      setThreadState(key, {
        status: "ready",
        error: null,
        items: latest.items.map((item) => (item.id === id ? res.item : item)),
      });
    } catch (err) {
      setThreadState(key, {
        ...prev,
        error: errorMessage(err),
      });
    }
  },

  async remove(client: AppsClient, scope: AppScope, id: string): Promise<void> {
    const key = scopeKey(scope);
    const prev = state[key] ?? IDLE_STATE;
    setThreadState(key, {
      ...prev,
      error: null,
      items: prev.items.filter((item) => item.id !== id),
    });
    try {
      await client.request<void>("DELETE", `/v1/apps/todo/items/${encodeURIComponent(id)}?${scopeQuery(scope)}`);
    } catch (err) {
      setThreadState(key, {
        ...prev,
        error: errorMessage(err),
      });
    }
  },

  async clearCompleted(client: AppsClient, scope: AppScope): Promise<void> {
    const key = scopeKey(scope);
    const prev = state[key] ?? IDLE_STATE;
    setThreadState(key, {
      ...prev,
      error: null,
      items: prev.items.filter((item) => !item.completed),
    });
    try {
      await client.request<{ deleted: number }>("DELETE", `/v1/apps/todo/items/completed?${scopeQuery(scope)}`);
    } catch (err) {
      setThreadState(key, {
        ...prev,
        error: errorMessage(err),
      });
    }
  },
};
