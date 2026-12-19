import type { AppsClient } from "../client.ts";
import type { AppScope } from "../types.ts";
import { reportChats, type ReportDigest } from "./report-source.ts";

/** What a report covers: every chat of the account, one private chat, or one group chat. */
export type ReportKind = "all" | "direct" | "group";

export type ReportDocument = {
  serverId: string;
  accountId: string;
  /** Empty for the all-chat report of a day; otherwise the one chat it covers. */
  threadId: string;
  threadName: string;
  kind: ReportKind;
  day: string;
  content: string;
  generation: number;
  createdAt: number;
  updatedAt: number;
};

export type ReportAccountState = {
  status: "idle" | "loading" | "ready" | "error";
  error: string | null;
  reports: ReportDocument[];
  generating: string[];
};

const EMPTY_REPORTS: ReportDocument[] = [];
const IDLE_STATE: ReportAccountState = {
  status: "idle",
  error: null,
  reports: EMPTY_REPORTS,
  generating: [],
};

function accountKey(scope: AppScope): string {
  return `${scope.serverId}:${scope.accountId}`;
}

function scopeQuery(scope: AppScope): string {
  return new URLSearchParams({ serverId: scope.serverId, accountId: scope.accountId }).toString();
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** Identifies one generation in flight: a chat (or "" for all chats) on one day. */
export function reportGenerationKey(threadId: string, day: string): string {
  return `${threadId}\n${day}`;
}

/**
 * One line of a report's prose for list rows: the first non-empty text line
 * with Markdown heading/list markers and inline decoration removed. It is a
 * plain string so the row can clip it to one line with CSS.
 */
export function reportPreview(content: string): string {
  for (const raw of content.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || /^#{1,6}\s/.test(line) || /^[-*_]{3,}$/.test(line)) continue;
    const text = line
      .replace(/^>\s?/, "")
      .replace(/^(?:[-*+]|\d+[.)])\s+/, "")
      .replace(/!\[[^\]]*\]\([^)]*\)/g, "")
      .replace(/\[([^\]]+)\]\([^)]*\)/g, "$1")
      .replace(/[*_`~]+/g, "")
      .trim();
    if (text) return text;
  }
  return "";
}

function byDayThenUpdate(left: ReportDocument, right: ReportDocument): number {
  return right.day.localeCompare(left.day) || right.updatedAt - left.updatedAt;
}

let state: Record<string, ReportAccountState> = {};
const listeners = new Set<() => void>();
const inFlightLoads = new Map<string, Promise<void>>();

function emit(): void {
  for (const listener of listeners) listener();
}

function setAccountState(key: string, next: ReportAccountState): void {
  state = { ...state, [key]: next };
  emit();
}

/**
 * In-memory cache backed by the plugin's Daily report API. Every report of an
 * account — the account-wide ones and the per-chat ones — is cached together,
 * because both the side panel and the workplace list read from this store.
 */
export const reportStore = {
  subscribe(listener: () => void): () => void {
    listeners.add(listener);
    return () => listeners.delete(listener);
  },

  snapshot(): Record<string, ReportAccountState> {
    return state;
  },

  forScope(map: Record<string, ReportAccountState>, scope: AppScope): ReportAccountState {
    return map[accountKey(scope)] ?? IDLE_STATE;
  },

  async load(client: AppsClient, scope: AppScope, force = false): Promise<void> {
    const key = accountKey(scope);
    const current = state[key];
    if (!force && current?.status === "ready") return;
    const pending = inFlightLoads.get(key);
    if (pending) return pending;

    setAccountState(key, {
      status: "loading",
      error: null,
      reports: current?.reports ?? EMPTY_REPORTS,
      generating: current?.generating ?? [],
    });

    const work = client
      .request<{ reports: ReportDocument[] }>("GET", `/v1/apps/report/reports?${scopeQuery(scope)}`)
      .then((res) => {
        setAccountState(key, {
          status: "ready",
          error: null,
          reports: res.reports,
          generating: state[key]?.generating ?? [],
        });
      })
      .catch((err) => {
        setAccountState(key, {
          status: "error",
          error: errorMessage(err),
          reports: state[key]?.reports ?? EMPTY_REPORTS,
          generating: state[key]?.generating ?? [],
        });
      })
      .finally(() => {
        inFlightLoads.delete(key);
      });

    inFlightLoads.set(key, work);
    return work;
  },

  /** Ask the Host to write (or rewrite) one day's report from the digest the panel collected. */
  async generate(
    client: AppsClient,
    scope: AppScope,
    day: string,
    digest: ReportDigest,
    timezone?: string,
    threadName?: string,
  ): Promise<ReportDocument> {
    const key = accountKey(scope);
    const current = state[key] ?? IDLE_STATE;
    const generationKey = reportGenerationKey(scope.threadId, day);
    if (current.generating.includes(generationKey)) throw new Error("a daily report is already being generated");
    const kind: ReportKind = scope.threadId
      ? digest.messages.some((message) => message.chatKind === "group")
        ? "group"
        : "direct"
      : "all";
    setAccountState(key, { ...current, generating: [...current.generating, generationKey] });
    try {
      const res = await client.request<{ report: ReportDocument }>(
        "POST",
        `/v1/apps/report/reports/${encodeURIComponent(day)}/generate`,
        {
          serverId: scope.serverId,
          accountId: scope.accountId,
          threadId: scope.threadId,
          ...(scope.threadId && threadName?.trim() ? { threadName: threadName.trim() } : {}),
          kind,
          day,
          ...(timezone ? { timezone } : {}),
          chats: reportChats(digest),
        },
      );
      const latest = state[key] ?? IDLE_STATE;
      setAccountState(key, {
        ...latest,
        status: "ready",
        error: null,
        reports: [
          res.report,
          ...latest.reports.filter(
            (item) => item.day !== res.report.day || (item.threadId ?? "") !== res.report.threadId,
          ),
        ].sort(byDayThenUpdate),
        generating: latest.generating.filter((item) => item !== generationKey),
      });
      return res.report;
    } catch (error) {
      const latest = state[key] ?? IDLE_STATE;
      setAccountState(key, {
        ...latest,
        generating: latest.generating.filter((item) => item !== generationKey),
      });
      throw error;
    }
  },
};
