import { isNativeTombstone, type NativeMessage, type NativeThread, type NativeWeChatClient } from "@agent-wechat/shared";
import { messageSummary } from "../../thread-preview.ts";

export type ReportChatKind = "direct" | "group";

/** One chat message handed to the daily report app. */
export type ReportDigestMessage = {
  chatName: string;
  chatKind: ReportChatKind;
  senderName: string;
  isSelf: boolean;
  text: string;
  /** Epoch milliseconds. */
  at: number;
};

export type ReportDigest = {
  messages: ReportDigestMessage[];
};

/** Which chats a digest covers. */
export type ReportDigestScope = {
  /** When set, only this chat is read. */
  threadId?: string;
  /** When no `threadId` is given: which chats to read. Defaults to all chats. */
  kind?: "all" | ReportChatKind;
  /** Resolve a group member's sender id to a display name. */
  resolveName?: (id: string) => string | undefined;
};

const THREAD_PAGE_LIMIT = 200;
const MESSAGE_PAGE_LIMIT = 200;
const MAX_PAGES_PER_THREAD = 20;
const MAX_MESSAGES = 400;
const MAX_TEXT = 2000;
const LOAD_CONCURRENCY = 4;

/**
 * Collect the chat messages of one account in `[since, until)`. With a
 * `threadId` only that chat is read (private or group). Without one, `kind`
 * picks direct chats, group chats, or all of them. System chats, recalled
 * messages and messages without readable text are left out. Times are epoch
 * milliseconds; the caller picks the day.
 */
export async function collectReportDigest(
  client: Pick<NativeWeChatClient, "threads" | "messages">,
  accountId: string,
  since: number,
  until: number,
  scope: ReportDigestScope = {},
): Promise<ReportDigest> {
  const threads: NativeThread[] = [];
  const seenCursors = new Set<string>();
  let cursor: string | null | undefined;
  do {
    const page = await client.threads(accountId, { limit: THREAD_PAGE_LIMIT, ...(cursor ? { cursor } : {}) });
    for (const item of page.items) if (!isNativeTombstone(item)) threads.push(item as NativeThread);
    cursor = page.nextCursor;
    if (cursor) {
      if (seenCursors.has(cursor)) break;
      seenCursors.add(cursor);
    }
  } while (cursor);

  const wantedKind = scope.kind ?? "all";
  const candidates = threads.filter((thread) => {
    if (thread.kind !== "direct" && thread.kind !== "group") return false;
    if (scope.threadId) {
      if (thread.id !== scope.threadId) return false;
    } else if (wantedKind !== "all" && thread.kind !== wantedKind) {
      return false;
    }
    const last = thread.lastMessage?.createdAt;
    const at = last ? Date.parse(last) : Number.NaN;
    return !Number.isFinite(at) || at >= since;
  });

  const parts: ReportDigestMessage[][] = candidates.map(() => []);
  let next = 0;
  const worker = async () => {
    while (next < candidates.length) {
      const index = next++;
      parts[index] = await loadThread(client, accountId, candidates[index]!, since, until, scope.resolveName);
    }
  };
  await Promise.all(Array.from({ length: Math.min(LOAD_CONCURRENCY, candidates.length) }, () => worker()));

  const messages = parts.flat().sort((left, right) => left.at - right.at);
  return { messages: messages.length > MAX_MESSAGES ? messages.slice(-MAX_MESSAGES) : messages };
}

async function loadThread(
  client: Pick<NativeWeChatClient, "messages">,
  accountId: string,
  thread: NativeThread,
  since: number,
  until: number,
  resolveName?: (id: string) => string | undefined,
): Promise<ReportDigestMessage[]> {
  const group = thread.kind === "group";
  const chatKind: ReportChatKind = group ? "group" : "direct";
  const chatName = thread.displayName?.trim() || thread.id;
  const found: ReportDigestMessage[] = [];
  let cursor: string | undefined;
  for (let pageIndex = 0; pageIndex < MAX_PAGES_PER_THREAD; pageIndex++) {
    const page = await client.messages(accountId, thread.id, {
      limit: MESSAGE_PAGE_LIMIT,
      ...(cursor ? { cursor } : {}),
    });
    let oldest = Number.POSITIVE_INFINITY;
    for (const raw of page.items) {
      if (isNativeTombstone(raw)) continue;
      const message = raw as NativeMessage;
      const at = message.createdAt ? Date.parse(message.createdAt) : Number.NaN;
      if (!Number.isFinite(at)) continue;
      oldest = Math.min(oldest, at);
      if (at < since || at >= until) continue;
      if (message.recall) continue;
      const isSelf = message.direction === "outgoing";
      const text = (message.body ?? "").trim() || messageSummary(message, isSelf ? null : chatName).text.trim();
      if (!text) continue;
      const senderName = isSelf
        ? ""
        : group
          ? message.senderId
            ? resolveName?.(message.senderId)?.trim() || message.senderId
            : ""
          : chatName;
      found.push({
        chatName,
        chatKind,
        senderName,
        isSelf,
        text: text.slice(0, MAX_TEXT),
        at,
      });
    }
    if (oldest < since || !page.nextCursor) break;
    cursor = page.nextCursor;
  }
  return found;
}

/** Group digest messages by conversation for the report API's `chats` field. */
export function reportChats(digest: ReportDigest) {
  const chats: Array<{
    name: string;
    kind: ReportChatKind;
    messages: Array<{ senderName: string; isSelf: boolean; text: string; at: number }>;
  }> = [];
  const byChat = new Map<string, (typeof chats)[number]>();
  for (const message of digest.messages) {
    const key = `${message.chatKind}\n${message.chatName}`;
    let chat = byChat.get(key);
    if (!chat) {
      chat = { name: message.chatName, kind: message.chatKind, messages: [] };
      byChat.set(key, chat);
      chats.push(chat);
    }
    chat.messages.push({
      senderName: message.senderName,
      isSelf: message.isSelf,
      text: message.text,
      at: message.at,
    });
  }
  return chats;
}
