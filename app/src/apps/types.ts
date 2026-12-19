import type { ComponentType } from "react";
import type { LucideIcon } from "lucide-react";
import type { NativeMessage } from "@agent-wechat/shared";
import type { AppsClient } from "./client.ts";
import type { ReportDigest } from "./report/report-source.ts";

export type AppId = "assistant" | "report" | "todo" | "links" | "files" | "notes";

/** Conversation scope shared across all apps so data stays isolated per hub, account, and thread. */
export type AppScope = {
  serverId: string;
  accountId: string;
  threadId: string;
};

/** Lightweight chat message snapshot attached on demand when prompting an app. */
export type ChatContextMessage = {
  senderName: string;
  isSelf: boolean;
  text: string;
  timestamp?: string;
};

/** Optional bridge giving a right-side panel app controlled access to the open chat. */
export type AppChatBridge = {
  isGroup: boolean;
  getRecentMessages: (limit: number) => ChatContextMessage[];
  insertDraft: (text: string) => void;
  /** Collects an account's chat messages of one day for the daily report app. */
  collectReportDigest?: (
    since: number,
    until: number,
    scope?: { threadId?: string; kind?: "all" | "direct" | "group" },
  ) => Promise<ReportDigest>;
};

/** Props passed by `SidePanel` to any app that provides a panel component. */
export type AppPanelProps = {
  scope: AppScope;
  conversationTitle: string;
  client: AppsClient;
  chatBridge?: AppChatBridge;
};

/** Context passed to an app's message-menu action when invoked from a chat message. */
export type AppMessageActionContext = {
  scope: AppScope;
  message: NativeMessage;
  senderName?: string;
  client: AppsClient;
  /** Opens this app inside the docked right-side panel. */
  openApp: () => void;
};

/** Optional extension point allowing an app to contribute an entry to the message "more" menu. */
export type AppMessageAction = {
  id: string;
  label: () => string;
  canApply: (message: NativeMessage) => boolean;
  /** Executes the action and optionally returns a short status message to show on the message row. */
  execute: (ctx: AppMessageActionContext) => Promise<string | null>;
};

/** Unified registration contract implemented by every right-side panel app. */
export type AppDefinition = {
  id: AppId;
  icon: LucideIcon;
  label: () => string;
  description: (name: string) => string;
  Panel?: ComponentType<AppPanelProps>;
  messageAction?: AppMessageAction;
};
