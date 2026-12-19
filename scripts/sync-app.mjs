#!/usr/bin/env node
/**
 * Syncs the plugin's copy of the client UI with an upstream `agent-wechat`
 * checkout (`packages/client-ui`, plus `packages/shared` when present).
 *
 * `app/` holds a copy of the client UI's sources, locales and top-level
 * files, which `scripts/build.mjs` bundles (see ../README.md). Run this after
 * upstream changes to bring the copy level and re-apply the plugin's
 * customizations, instead of hand-copying files:
 *
 *   pnpm sync                                 # copy, then customize
 *   pnpm sync:check                           # list what differs; exit 1 if any
 *   node scripts/sync-app.mjs --upstream dir  # point at a specific checkout
 *
 * Upstream resolution order:
 *   1. `--upstream <dir>` (monorepo root or `packages/client-ui` dir)
 *   2. `AGENT_WECHAT_ROOT` environment variable
 *   3. `../agent-wechat` beside this repository
 *
 * A customization replaces an anchor that must occur exactly once in the
 * upstream file. When a change to `packages/client-ui` moves or rewords an
 * anchor, this command stops and names it: re-apply that customization at its
 * new home and update the anchor here.
 */
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, relative, resolve, sep } from "node:path";

const PLUGIN = resolve(import.meta.dirname, "..");

/** Top-level files of `packages/client-ui` that the copy mirrors. */
const FILES = [".gitignore", "CHANGELOG.md", "index.html", "package.json", "README.md", "tsconfig.json"];

/** Directories of `packages/client-ui` that the copy mirrors. */
const DIRECTORIES = ["locales", "src"];

/** The plugin's own files, kept inside the mirrored directories. */
const OWN_FILES = new Set([
  "src/hub-bridge.ts",
  "src/page-root.ts",
  "src/apps-bridge.ts",
  "src/apps/report/index.ts",
  "src/apps/report/report-panel.tsx",
  "src/apps/report/report-panel.css",
  "src/apps/report/report-content.tsx",
  "src/apps/report/report-sections.ts",
  "src/apps/report/report-store.ts",
  "src/apps/report/report-source.ts",
  "src/workplace/workplace-report-view.tsx",
]);

/** What replaces the standalone auto-mount at the end of `src/main.tsx`. */
const STANDALONE_MOUNT = [
  "// Standalone browser entry. The DSH plugin imports Root and renders it into",
  "// its own panel; the flag keeps this auto-mount from double-rendering there.",
  "if (!(globalThis as { __AGENT_WECHAT_EMBEDDED__?: boolean }).__AGENT_WECHAT_EMBEDDED__) {",
  '  createRoot(document.getElementById("root")!).render(<Root />);',
  "}",
].join("\n");

/**
 * The plugin's changes to the copied files. Each `find` must occur exactly
 * once in the upstream file; a multi-line replacement takes the indentation of
 * its anchor's line.
 */
const CUSTOMIZATIONS = [
  {
    file: "src/main.tsx",
    edits: [
      // Glue to the plugin's own modules.
      {
        find: 'import { ConnectionForm, Login } from "./login.tsx";',
        replace: [
          'import { ConnectionForm, Login } from "./login.tsx";',
          'import { bridgedBootstrap } from "./hub-bridge.ts";',
          'import { pageRoot } from "./page-root.ts";',
        ].join("\n"),
      },
      // The theme class also goes on the page root, which declares the app's colour tokens.
      {
        find: 'document.body.classList.toggle("dark", dark);',
        replace: ['pageRoot().classList.toggle("dark", dark);', 'document.body.classList.toggle("dark", dark);'].join("\n"),
      },
      // Under DSH the Host publishes the desktop hub's session; open that before
      // the form. Spelled out in full so Biome's preferred wrapping is stable.
      {
        find: 'void (desktop ? desktopInvoke<DesktopSession | null>("desktop_bootstrap").then((session) => (session ? desktopConnect(session) : null)) : bootstrap())',
        replace: [
          "void (",
          '  desktop ? desktopInvoke<DesktopSession | null>("desktop_bootstrap").then((session) => (session ? desktopConnect(session) : null)) : bridgedBootstrap()',
          ")",
        ].join("\n"),
      },
      // Page-level state stays off the host's `document.body` (see page-root.ts).
      {
        find: 'document.body.classList.toggle("onboarding-active", !connection || changingHub);',
        replace: 'pageRoot().classList.toggle("onboarding-active", !connection || changingHub);',
      },
      {
        find: 'document.body.classList.toggle("onboarding-active", !showing);',
        replace: 'pageRoot().classList.toggle("onboarding-active", !showing);',
      },
      // The plugin renders Root into its own panel.
      { find: "function Root() {", replace: "export function Root() {" },
      { find: 'createRoot(document.getElementById("root")!).render(<Root />);', replace: STANDALONE_MOUNT },
    ],
  },
  {
    file: "src/login.tsx",
    edits: [
      { find: "bootstrap, connect, control, previewHubs, simulatorClock", replace: "bootstrap, control, previewHubs, simulatorClock" },
      {
        find: 'import { ErrorNotice, Icon, Welcome } from "./ui.tsx";',
        replace: [
          'import { ErrorNotice, Icon, Welcome } from "./ui.tsx";',
          'import { bridgedConnect, saveHubConnection, savedHubConnection, suggestedHubEndpoint } from "./hub-bridge.ts";',
        ].join("\n"),
      },
      // The form starts from the hub the panel is expected to reach, or from
      // the hub this browser connected to last time.
      {
        find: "useState(initialEndpoint ?? location.origin)",
        replace: "useState(initialEndpoint ?? savedHubConnection()?.endpoint ?? suggestedHubEndpoint())",
      },
      { find: '[token, setToken] = useState("");', replace: '[token, setToken] = useState(savedHubConnection()?.token ?? "");' },
      {
        find: "const connection = remembered ?? (await connect(endpoint, token));",
        replace: [
          "const connection = remembered ?? (await bridgedConnect(endpoint, token));",
          "saveHubConnection(connection.endpoint, token);",
        ].join("\n"),
      },
    ],
  },
  {
    file: "src/settings-connect-hub-form.tsx",
    edits: [
      // Under DSH a web connection goes through the same bridge as the first-run
      // form, and keeps the address and key for the next visit.
      {
        find: 'import { connect, type Connection } from "./connection.ts";',
        replace: [
          'import type { Connection } from "./connection.ts";',
          'import { bridgedConnect, saveHubConnection, savedHubConnection } from "./hub-bridge.ts";',
        ].join("\n"),
      },
      {
        find: 'const [endpoint, setEndpoint] = useState("");',
        replace: 'const [endpoint, setEndpoint] = useState(desktop ? "" : (savedHubConnection()?.endpoint ?? ""));',
      },
      {
        find: 'const [accessKey, setAccessKey] = useState("");',
        replace: 'const [accessKey, setAccessKey] = useState(desktop ? "" : (savedHubConnection()?.token ?? ""));',
      },
      {
        find: "const next = await connect(endpoint, accessKey);",
        replace: ["const next = await bridgedConnect(endpoint, accessKey);", "saveHubConnection(next.endpoint, accessKey);"].join("\n"),
      },
    ],
  },
  {
    file: "src/apps/client.ts",
    edits: [
      // Glue to the plugin's own module.
      {
        find: 'import { desktop } from "../desktop.ts";',
        replace: ['import { desktop } from "../desktop.ts";', 'import { appsBridgeTarget } from "../apps-bridge.ts";'].join("\n"),
      },
      // Under DSH the apps service is a same-origin route on the GUI, not a
      // separate process on port 6180, so it needs no bearer token.
      {
        find: "const { baseUrl, token } = readBrowserConfig();",
        replace: [
          "const bridge = appsBridgeTarget();",
          "const { baseUrl, token } = bridge ? { baseUrl: bridge.baseUrl, token: undefined } : readBrowserConfig();",
        ].join("\n"),
      },
      // The bridge route is anonymous; the per-session nonce is what admits a call.
      {
        find: "if (token) headers.Authorization = `Bearer ${token}`;",
        replace: [
          "if (token) headers.Authorization = `Bearer ${token}`;",
          'if (bridge) headers["X-Agent-Wechat-Apps-Nonce"] = bridge.nonce;',
        ].join("\n"),
      },
    ],
  },
  {
    /*
     * The chat font size attribute is page-level state. Standalone it goes on
     * `document.documentElement`, where `:root[data-chat-font-size=…]` expects
     * it; in the DSH panel the CSS is scoped to `.dsh-wechat-app`, so the
     * attribute must go on the same page root the other page-level state uses.
     * The module-level apply at import time runs before the panel host exists,
     * so it waits for the host (see wechat-app.tsx's `ensureAppHost`).
     */
    file: "src/chat-font-size.ts",
    edits: [
      {
        find: 'import { useSyncExternalStore } from "react";',
        replace: ['import { useSyncExternalStore } from "react";', 'import { pageRoot } from "./page-root.ts";'].join("\n"),
      },
      {
        find: "const root = typeof document !== \"undefined\" ? document.documentElement : null;",
        replace: "const root = typeof document !== \"undefined\" ? pageRoot() : null;",
      },
      {
        find: "ensureStorageListener();\napplyChatFontSize(preference);",
        replace: "ensureStorageListener();\nif (globalThis.__AGENT_WECHAT_PAGE_ROOT__) applyChatFontSize(preference);",
      },
    ],
  },
  {
    file: "src/apps/types.ts",
    edits: [
      {
        find: "import type { AppsClient } from \"./client.ts\";",
        replace: "import type { AppsClient } from \"./client.ts\";\nimport type { ReportDigest } from \"./report/report-source.ts\";",
      },
      {
        find: "export type AppId = \"assistant\" | \"todo\" | \"links\" | \"files\" | \"notes\";",
        replace: "export type AppId = \"assistant\" | \"report\" | \"todo\" | \"links\" | \"files\" | \"notes\";",
      },
      {
        find: "  getRecentMessages: (limit: number) => ChatContextMessage[];\n  insertDraft: (text: string) => void;\n};",
        replace: "  getRecentMessages: (limit: number) => ChatContextMessage[];\n  insertDraft: (text: string) => void;\n  /** Collects an account's chat messages of one day for the daily report app. */\n  collectReportDigest?: (\n    since: number,\n    until: number,\n    scope?: { threadId?: string; kind?: \"all\" | \"direct\" | \"group\" },\n  ) => Promise<ReportDigest>;\n};",
      },
    ],
  },
  {
    file: "src/apps/registry.ts",
    edits: [
      {
        find: "import { assistantApp } from \"./assistant/index.ts\";\nimport { todoApp } from \"./todo/index.ts\";",
        replace: "import { assistantApp } from \"./assistant/index.ts\";\nimport { reportApp } from \"./report/index.ts\";\nimport { todoApp } from \"./todo/index.ts\";",
      },
      {
        find: "export const APP_REGISTRY: readonly AppDefinition[] = [\n  assistantApp,\n  todoApp,",
        replace: "export const APP_REGISTRY: readonly AppDefinition[] = [\n  assistantApp,\n  reportApp,\n  todoApp,",
      },
    ],
  },
  {
    file: "src/shell-workspace.tsx",
    edits: [
      {
        find: "import { messageSummary } from \"./thread-preview.ts\";",
        replace: "import { collectReportDigest } from \"./apps/report/report-source.ts\";\nimport { messageSummary } from \"./thread-preview.ts\";",
      },
      {
        find: "      <WorkplaceWorkspace here={here} view={view} client={appsClient} resolveThreadName={name} onOpenChat={(threadId) => select(threadId, \"push\", false)} />",
        replace: "      <WorkplaceWorkspace\n        here={here}\n        view={view}\n        client={appsClient}\n        resolveThreadName={name}\n        onOpenChat={(threadId) => select(threadId, \"push\", false)}\n        collectReportDigest={(since, until) =>\n          collectReportDigest(connection.session.client, state.account ?? \"\", since, until, { kind: \"all\" })\n        }\n      />",
      },
      {
        find: "          insertDraft(text) {\n            changeDraft(text);\n            focusMessage();\n          },\n        }\n      : undefined;",
        replace: "          insertDraft(text) {\n            changeDraft(text);\n            focusMessage();\n          },\n          collectReportDigest(since, until, scope) {\n            return collectReportDigest(connection.session.client, state.account ?? \"\", since, until, {\n              ...scope,\n              resolveName: (id) => name(id),\n            });\n          },\n        }\n      : undefined;",
      },
    ],
  },
  {
    file: "src/workplace/workplace-workspace.tsx",
    edits: [
      {
        find: "import { APP_REGISTRY } from \"../apps/registry.ts\";\nimport type { AppDefinition, AppId } from \"../apps/types.ts\";",
        replace: "import { APP_REGISTRY } from \"../apps/registry.ts\";\nimport type { ReportDigest } from \"../apps/report/report-source.ts\";\nimport type { AppDefinition, AppId } from \"../apps/types.ts\";",
      },
      {
        find: "import type { ViewRoute } from \"../routes.ts\";\nimport { WorkplaceTodoView } from \"./workplace-todo-view.tsx\";",
        replace: "import type { ViewRoute } from \"../routes.ts\";\nimport { WorkplaceReportView } from \"./workplace-report-view.tsx\";\nimport { WorkplaceTodoView } from \"./workplace-todo-view.tsx\";",
      },
      {
        find: "const WORKPLACE_ENABLED_APPS: ReadonlySet<AppId> = new Set([\"todo\"]);",
        replace: "const WORKPLACE_ENABLED_APPS: ReadonlySet<AppId> = new Set([\"todo\", \"report\"]);",
      },
      {
        find: "  onOpenChat: (threadId: string) => void;\n};",
        replace: "  onOpenChat: (threadId: string) => void;\n  /** Collects every chat of the account in `[since, until)` for the workplace report. */\n  collectReportDigest: (since: number, until: number) => Promise<ReportDigest>;\n};",
      },
      {
        find: "export function WorkplaceWorkspace({ here, view, client, resolveThreadName, onOpenChat }: WorkplaceWorkspaceProps) {",
        replace: "export function WorkplaceWorkspace({\n  here,\n  view,\n  client,\n  resolveThreadName,\n  onOpenChat,\n  collectReportDigest,\n}: WorkplaceWorkspaceProps) {",
      },
      {
        find: "  const activeApp = view.name === \"workplace-app\" && view.app === \"todo\" ? \"todo\" : null;",
        replace: "  const activeApp =\n    view.name === \"workplace-app\" && (view.app === \"todo\" || view.app === \"report\") ? view.app : null;",
      },
      {
        find: "            onOpenChat={onOpenChat}\n          />\n        ) : (\n          <div className=\"workplace-home\">",
        replace: "            onOpenChat={onOpenChat}\n          />\n        ) : activeApp === \"report\" ? (\n          <WorkplaceReportView\n            serverId={here.server}\n            accountId={here.account}\n            client={client}\n            resolveThreadName={resolveThreadName}\n            onBack={() => router.push({ name: \"workplace\", ...here })}\n            onOpenChat={onOpenChat}\n            collectReportDigest={collectReportDigest}\n          />\n        ) : (\n          <div className=\"workplace-home\">",
      },
    ],
  },
  {
    file: "locales/en.json",
    edits: [
      {
        find: "  \"sidePanel\": {\n    \"apps\": {",
        replace: "  \"report\": {\n    \"title\": \"Daily report\",\n    \"openWorkplace\": \"Open the workplace report\",\n    \"scopeAll\": \"All chats\",\n    \"scopeThread\": \"Private chat with {{name}}\",\n    \"scopeGroup\": \"Group chat {{name}}\",\n    \"everyTab\": \"All\",\n    \"allTab\": \"Overall report\",\n    \"tabsLabel\": \"Report kinds\",\n    \"directTab\": \"Private chat reports\",\n    \"groupTab\": \"Group chat reports\",\n    \"workplaceSubtitle\": \"Summaries of today's chats\",\n    \"todayAllTitle\": \"Today's overall report\",\n    \"todayAllHint\": \"Collect today's private and group chats and let the assistant write the summary and key points.\",\n    \"generateAll\": \"Generate today's overall report\",\n    \"regenerateAll\": \"Regenerate today's overall report\",\n    \"workplaceCollecting\": \"Reading today's chats…\",\n    \"workplaceGenerating\": \"Writing the report…\",\n    \"workplaceEmptyTitle\": \"No daily reports yet\",\n    \"workplaceEmptyHint\": \"Generate an overall report for all chats of the day, or open a chat's side panel to write a report for that chat alone.\",\n    \"allReports\": \"All reports\",\n    \"reportCount\": \"{{count}} reports\",\n    \"backToList\": \"Back to all reports\",\n    \"openChat\": \"Open chat\",\n    \"loadFailed\": \"Could not load daily reports\",\n    \"todayOption\": \"Today\",\n    \"generate\": \"Generate report\",\n    \"update\": \"Regenerate\",\n    \"generating\": \"Writing the report…\",\n    \"collecting\": \"Reading chats…\",\n    \"privateOnly\": \"This private chat only\",\n    \"groupOnly\": \"This group chat only\",\n    \"noMessages\": \"No messages were found for today.\",\n    \"noBridge\": \"The report source is not available.\",\n    \"generateFailed\": \"The report could not be generated.\",\n    \"stats\": \"{{chats}} chats · {{messages}} messages\",\n    \"meta\": \"Updated {{time}} · v{{count}}\",\n    \"loading\": \"Loading daily reports…\",\n    \"emptyTitle\": \"No report for today\",\n    \"emptyHint\": \"Collect today's chat messages and let the assistant write the summary and key points.\",\n    \"emptyAll\": \"No overall reports yet\",\n    \"emptyDirect\": \"No private-chat reports yet\",\n    \"emptyGroup\": \"No group-chat reports yet\",\n    \"tabHint\": \"Open a private or group chat and use the Daily report app in its side panel to write that chat's report.\",\n    \"allTabHint\": \"Use the button above to generate today's overall report. It covers every private and group chat of the day.\",\n    \"retry\": \"Retry\",\n    \"pastDay\": \"A past day's report is read-only.\",\n    \"backToToday\": \"Back to today\",\n    \"historyLabel\": \"View a past day's report\",\n    \"sectionSummary\": \"Summary\",\n    \"sectionPoints\": \"Key points\",\n    \"sectionTodos\": \"Possible todos\",\n    \"todoAdd\": \"Add to todo\",\n    \"todoAdded\": \"Added to todo\",\n    \"todoAdding\": \"Adding…\",\n    \"todoAddFailed\": \"Could not add the todo\",\n    \"footnote\": \"Covers this chat's messages of the day only. Generated by the DSH assistant — review before relying on it.\"\n  },\n  \"sidePanel\": {\n    \"apps\": {",
      },
      {
        find: "      \"todos\": {",
        replace: "      \"report\": {\n        \"description\": \"Write a daily summary of this conversation ({{name}}) here.\",\n        \"label\": \"Daily report\"\n      },\n      \"todos\": {",
      },
      {
        find: "    \"chipDraftReply\": \"Draft a reply\",",
        replace: "    \"chatTitleDirect\": \"Conversation with {{name}}\",\n    \"chatTitleGroup\": \"Group chat {{name}}\",\n    \"chipDraftReply\": \"Draft a reply\",",
      },
    ],
  },
  {
    file: "locales/zh-CN.json",
    edits: [
      {
        find: "  \"sidePanel\": {\n    \"apps\": {",
        replace: "  \"report\": {\n    \"title\": \"日报\",\n    \"openWorkplace\": \"打开工作台日报\",\n    \"scopeAll\": \"全部聊天\",\n    \"scopeThread\": \"与 {{name}} 的私聊\",\n    \"scopeGroup\": \"群聊 {{name}}\",\n    \"everyTab\": \"全部\",\n    \"allTab\": \"总日报\",\n    \"tabsLabel\": \"日报类型\",\n    \"directTab\": \"私聊日报\",\n    \"groupTab\": \"群日报\",\n    \"workplaceSubtitle\": \"汇总当天所有聊天的日报\",\n    \"todayAllTitle\": \"今日总日报\",\n    \"todayAllHint\": \"读取今天所有私聊和群聊的消息，让助手帮你总结关键内容。\",\n    \"generateAll\": \"生成今日总日报\",\n    \"regenerateAll\": \"重新生成今日总日报\",\n    \"workplaceCollecting\": \"正在读取今天的聊天…\",\n    \"workplaceGenerating\": \"正在撰写日报…\",\n    \"workplaceEmptyTitle\": \"还没有日报\",\n    \"workplaceEmptyHint\": \"生成一份当天所有聊天的总日报，或者在聊天窗口的侧栏里生成该聊天的日报。\",\n    \"allReports\": \"全部日报\",\n    \"reportCount\": \"共 {{count}} 份\",\n    \"backToList\": \"返回全部日报\",\n    \"openChat\": \"打开聊天\",\n    \"loadFailed\": \"加载日报失败\",\n    \"todayOption\": \"今天\",\n    \"generate\": \"生成日报\",\n    \"update\": \"重新生成\",\n    \"generating\": \"正在撰写日报…\",\n    \"collecting\": \"正在读取聊天…\",\n    \"privateOnly\": \"仅统计当前私聊\",\n    \"groupOnly\": \"仅统计当前群聊\",\n    \"noMessages\": \"今天没有找到消息。\",\n    \"noBridge\": \"当前会话无法读取聊天记录。\",\n    \"generateFailed\": \"生成日报失败。\",\n    \"stats\": \"{{chats}} 个聊天 · {{messages}} 条消息\",\n    \"meta\": \"{{time}} 更新 · 第 {{count}} 版\",\n    \"loading\": \"正在加载日报…\",\n    \"emptyTitle\": \"今天还没有日报\",\n    \"emptyHint\": \"读取今天的聊天消息，让助手帮你总结关键内容。\",\n    \"emptyAll\": \"还没有总日报\",\n    \"emptyDirect\": \"还没有私聊日报\",\n    \"emptyGroup\": \"还没有群聊日报\",\n    \"tabHint\": \"打开私聊或群聊，在侧栏的日报应用中生成该聊天的日报。\",\n    \"allTabHint\": \"点击上方按钮生成今日总日报，汇总当天所有私聊和群聊。\",\n    \"retry\": \"重试\",\n    \"pastDay\": \"历史日报为只读内容。\",\n    \"backToToday\": \"回到今天\",\n    \"historyLabel\": \"查看历史日报\",\n    \"sectionSummary\": \"一句话总结\",\n    \"sectionPoints\": \"重点内容\",\n    \"sectionTodos\": \"可能待办\",\n    \"todoAdd\": \"加入待办\",\n    \"todoAdded\": \"已加入待办\",\n    \"todoAdding\": \"加入中…\",\n    \"todoAddFailed\": \"加入待办失败\",\n    \"footnote\": \"仅包含当前聊天的当天内容，由 DSH 助手生成，请核对后参考。\"\n  },\n  \"sidePanel\": {\n    \"apps\": {",
      },
      {
        find: "      \"todos\": {",
        replace: "      \"report\": {\n        \"description\": \"在这里生成当前对话（{{name}}）的日报。\",\n        \"label\": \"日报\"\n      },\n      \"todos\": {",
      },
      {
        find: "    \"chipDraftReply\": \"起草回复\",",
        replace: "    \"chatTitleDirect\": \"与{{name}}的对话\",\n    \"chatTitleGroup\": \"群聊{{name}}对话\",\n    \"chipDraftReply\": \"起草回复\",",
      },
    ],
  },
  {
    file: "src/apps/assistant/assistant-store.ts",
    edits: [
      {
        find: "  async createSession(client: AppsClient, scope: AppScope): Promise<AssistantSession> {",
        replace: "  async createSession(client: AppsClient, scope: AppScope, title?: string): Promise<AssistantSession> {",
      },
      {
        find: "      threadId: scope.threadId,\n    });\n    const latest = snapshot.threads[key] ?? IDLE_THREAD_STATE;",
        replace: "      threadId: scope.threadId,\n      ...(title ? { title } : {}),\n    });\n    const latest = snapshot.threads[key] ?? IDLE_THREAD_STATE;",
      },
      {
        find: "  async sendPrompt(client: AppsClient, scope: AppScope, rawText: string, chatContext?: ChatContextMessage[]): Promise<boolean> {",
        replace: "  async sendPrompt(\n    client: AppsClient,\n    scope: AppScope,\n    rawText: string,\n    chatContext?: ChatContextMessage[],\n    title?: string,\n  ): Promise<boolean> {",
      },
      {
        find: "      if (!sessionId) {\n        const created = await this.createSession(client, scope);\n        sessionId = created.id;\n      }",
        replace: "      if (!sessionId) {\n        const created = await this.createSession(client, scope, title);\n        sessionId = created.id;\n      }",
      },
    ],
  },
  {
    file: "src/apps/assistant/assistant-panel.tsx",
    edits: [
      {
        find: "const DEFAULT_SESSION_TITLE = \"New conversation\";\n\n/** Right-side panel app connecting the active chat to a DSH-backed AI assistant. */",
        replace: "const DEFAULT_SESSION_TITLE = \"New conversation\";\n\n/** Default assistant conversation names follow the chat the panel was opened from. */\nfunction chatSessionTitle(conversationTitle: string, isGroup: boolean | undefined): string | undefined {\n  const name = conversationTitle.trim();\n  if (!name) return undefined;\n  return isGroup ? t(\"assistant.chatTitleGroup\", { name }) : t(\"assistant.chatTitleDirect\", { name });\n}\n\n/** Right-side panel app connecting the active chat to a DSH-backed AI assistant. */",
      },
      {
        find: "  const contextLabel = conversationTitle.trim() || t(\"sidePanel.title\");",
        replace: "  const contextLabel = conversationTitle.trim() || t(\"sidePanel.title\");\n  const defaultSessionTitle = chatSessionTitle(conversationTitle, chatBridge?.isGroup);",
      },
      {
        find: "    void assistantStore.sendPrompt(client, scope, trimmed, context).then((ok) => {",
        replace: "    void assistantStore.sendPrompt(client, scope, trimmed, context, defaultSessionTitle).then((ok) => {",
      },
      {
        find: "        <IconButton size=\"xs\" label={t(\"assistant.newSession\")} onClick={() => void assistantStore.createSession(client, scope)}>",
        replace: "        <IconButton\n          size=\"xs\"\n          label={t(\"assistant.newSession\")}\n          onClick={() => void assistantStore.createSession(client, scope, defaultSessionTitle)}\n        >",
      },
    ],
  },

];

/** Relative paths of the regular files under `dir`, `/`-separated. */
function listFiles(dir, base = dir) {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return listFiles(path, base);
    return entry.isFile() ? [relative(base, path).split(sep).join("/")] : [];
  });
}

/** Apply the customizations of one file to its upstream text, LF-ended. */
function customize(file, text) {
  const edits = CUSTOMIZATIONS.filter((item) => item.file === file).flatMap((item) => item.edits);
  for (const { find, replace } of edits) {
    const occurrences = text.split(find).length - 1;
    if (occurrences !== 1) {
      throw Error(`${file}: the anchor occurs ${occurrences} times, expected once: ${JSON.stringify(find)}`);
    }
    const at = text.indexOf(find);
    const before = text.slice(text.lastIndexOf("\n", at) + 1, at);
    const indent = /^[ \t]*$/.test(before) ? before : "";
    text = text.replace(find, () => replace.replaceAll("\n", `\n${indent}`));
  }
  return text;
}

/** Text with CRLF line endings, as a Git checkout on Windows has them, read as LF. */
function lf(text) {
  return text.replaceAll("\r\n", "\n");
}

/** Remove `dir`'s empty subdirectories, then `dir` itself if it is empty too. */
function pruneEmpty(dir) {
  if (!existsSync(dir)) return;
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (entry.isDirectory()) pruneEmpty(join(dir, entry.name));
  }
  if (readdirSync(dir).length === 0) rmSync(dir, { recursive: true });
}

/** Top-level files of `packages/shared` mirrored into `vendor/agent-wechat-shared`. */
const SHARED_FILES = ["package.json", "tsconfig.json"];

/** Directories of `packages/shared` mirrored into `vendor/agent-wechat-shared`. */
const SHARED_DIRECTORIES = ["src"];

/** Resolve the upstream `client-ui` and optional `shared` directories from CLI/env/default. */
function resolveUpstream(argv) {
  let raw;
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg.startsWith("--upstream=")) {
      raw = arg.slice("--upstream=".length);
    } else if (arg === "--upstream") {
      const next = argv[i + 1];
      if (!next || next.startsWith("--")) throw new Error("--upstream requires a directory path");
      raw = next;
      i++;
    }
  }
  const base = resolve(raw || process.env.AGENT_WECHAT_ROOT || resolve(PLUGIN, "..", "agent-wechat"));
  const monorepoUi = join(base, "packages", "client-ui");
  if (existsSync(join(monorepoUi, "src")) && existsSync(join(monorepoUi, "locales"))) {
    const monorepoShared = join(base, "packages", "shared");
    const shared = existsSync(join(monorepoShared, "src")) ? monorepoShared : null;
    return { ui: monorepoUi, shared };
  }
  if (existsSync(join(base, "src")) && existsSync(join(base, "locales"))) {
    const siblingShared = resolve(base, "..", "shared");
    const shared = existsSync(join(siblingShared, "src")) ? siblingShared : null;
    return { ui: base, shared };
  }
  throw new Error(`Upstream client-ui not found at ${base}; pass --upstream <dir> or set AGENT_WECHAT_ROOT`);
}

/** Mirror files and directories from `sourceDir` into `targetDir` and report differences. */
function mirrorTree({ sourceDir, targetDir, files, directories, ownFiles = new Set(), transform, check }) {
  const mirrored = [...files, ...directories.flatMap((dir) => listFiles(join(sourceDir, dir)).map((rel) => `${dir}/${rel}`))];
  const changes = [];
  for (const rel of mirrored) {
    if (ownFiles.has(rel)) throw Error(`${sourceDir} now has ${rel}, which the plugin keeps as its own file`);
    const source = lf(readFileSync(join(sourceDir, rel), "utf8"));
    const content = transform ? transform(rel, source) : source;
    const target = join(targetDir, rel);
    if (existsSync(target) && lf(readFileSync(target, "utf8")) === content) continue;
    changes.push({ rel, state: check ? (existsSync(target) ? "changed" : "missing") : "copied" });
    if (check) continue;
    mkdirSync(dirname(target), { recursive: true });
    writeFileSync(target, content, "utf8");
  }
  const extra = directories
    .filter((dir) => existsSync(join(targetDir, dir)))
    .flatMap((dir) => listFiles(join(targetDir, dir)).map((rel) => `${dir}/${rel}`))
    .filter((rel) => !mirrored.includes(rel) && !ownFiles.has(rel));
  for (const rel of extra) {
    changes.push({ rel, state: "removed" });
    if (!check) rmSync(join(targetDir, rel));
  }
  if (!check && changes.length > 0) {
    for (const dir of directories) pruneEmpty(join(targetDir, dir));
  }
  return { mirroredCount: mirrored.length, changes };
}

/** Print sync status for one mirrored directory relative to the plugin root. */
function reportMirror({ targetDir, sourceDir, mirroredCount, ownFiles = new Set(), changes, check }) {
  const to = relative(PLUGIN, targetDir).split(sep).join("/");
  if (changes.length === 0) {
    const own = [...ownFiles].filter((rel) => existsSync(join(targetDir, rel)));
    const extra = own.length ? ` plus ${own.join(", ")}` : "";
    console.log(`${to} is in sync with ${sourceDir}: ${mirroredCount} copied files${extra}.`);
    return;
  }
  console.log(check ? `${to} differs from ${sourceDir}; run \`pnpm sync\`, then commit:` : `Brought ${to} level with ${sourceDir}:`);
  for (const { rel, state } of changes) {
    console.log(`  ${state.padEnd(8)} ${to}/${rel}`);
  }
}

function main() {
  const argv = process.argv.slice(2);
  const check = argv.includes("--check");
  const upstream = resolveUpstream(argv);

  const appDir = join(PLUGIN, "app");
  const appResult = mirrorTree({
    sourceDir: upstream.ui,
    targetDir: appDir,
    files: FILES,
    directories: DIRECTORIES,
    ownFiles: OWN_FILES,
    transform: (rel, source) => (CUSTOMIZATIONS.some((item) => item.file === rel) ? customize(rel, source) : source),
    check,
  });
  reportMirror({
    targetDir: appDir,
    sourceDir: upstream.ui,
    mirroredCount: appResult.mirroredCount,
    ownFiles: OWN_FILES,
    changes: appResult.changes,
    check,
  });

  let sharedChanges = 0;
  if (upstream.shared) {
    const sharedDir = join(PLUGIN, "vendor", "agent-wechat-shared");
    const sharedResult = mirrorTree({
      sourceDir: upstream.shared,
      targetDir: sharedDir,
      files: SHARED_FILES,
      directories: SHARED_DIRECTORIES,
      check,
    });
    sharedChanges = sharedResult.changes.length;
    reportMirror({
      targetDir: sharedDir,
      sourceDir: upstream.shared,
      mirroredCount: sharedResult.mirroredCount,
      changes: sharedResult.changes,
      check,
    });

    if (!check && (sharedChanges > 0 || !existsSync(join(sharedDir, "dist", "index.js")))) {
      const tscBin = join(PLUGIN, "node_modules", "typescript", "bin", "tsc");
      if (existsSync(tscBin)) {
        execFileSync(process.execPath, [tscBin, "-p", join(sharedDir, "tsconfig.json")], { stdio: "inherit" });
      } else {
        console.log("Run `pnpm install && pnpm build:shared` to compile vendor/agent-wechat-shared/dist.");
      }
    }
  }

  if (check && (appResult.changes.length > 0 || sharedChanges > 0)) {
    process.exitCode = 1;
  }
}

try {
  main();
} catch (error) {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
}
