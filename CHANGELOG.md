# dsh-agent-wechat-client

## Unreleased

### Minor Changes

- Structured daily reports: the prompt now asks for 一句话总结 / 重点内容 / 可能待办 (at most 5 key points for the all-chats report), both report views render the three sections, and each possible todo has an 加入待办 button that adds it to the Todo app (the report's chat, or the workplace list for the all-chats report) without duplicates.

- Workplace Daily report list: adds an 全部 (All) tab before 总日报 / 私聊日报 / 群日报, and each row now shows the report's first prose line as a one-line preview (the day sits on the title line).

- Daily report group chats: group chats now get a report from their side panel like private chats. A report is bound to its chat by `threadId` and a `kind` (`all`, `direct` or `group`), group messages resolve sender names, and the prompt and chat log name the group. The workplace report app's list is split into 总日报 / 私聊日报 / 群聊日报 tabs; its all-chats report covers the day's private and group chats, and the list route accepts a `kind` filter.

- Assistant conversations are named after the chat they were started in: a private chat's session gets the title 与<name>的对话, a group chat's 群聊<name>对话 (localized), and the DSH session is renamed to the same title.

- Daily report side-panel app: collects the account's private-chat messages of one day (group chats, recalled messages and tombstones excluded), asks a fresh DSH session for a Markdown summary with 今日总结 / 关键内容 sections, stores it per server, account and day in the apps database, and hands the previous report back to the model when the same day is regenerated. Report sessions refuse tool approvals and questions.

- Daily report scopes: a private chat's side panel now generates a report for that chat only (`threadId` + chat name are stored with the report, and only that chat's messages go to the model); the account-wide report covers every private chat. Reports of both scopes coexist per day and the list route returns them all. The workplace gains a Daily report app that lists every report, generates the all-chats report for the day, and opens a report back in its chat.

- The hub connection is remembered: after a successful connect the hub address and access key are kept in browser storage and the panel reconnects on later visits without asking again. The connect form (first run and Settings → Hubs) is prefilled with the saved values so either can be changed.

- Assistant side-panel app: chat with a real DSH session per WeChat thread. The Host serves upstream's `/v1/apps/assistant` API in-process on `ctx.sessionController` (no child `dsh` process), keeps the timeline in the apps SQLite database, and answers tool approvals and `ask_user_question` prompts from the panel via listeners on the session's Agent. Sessions run in `${DSH_HOME}/agent-wechat/assistant/workspace` with the profile's default model and full tool set; every approval is asked in the panel.

- The chat side panel's apps now work inside the DSH panel. The plugin serves the apps API (`/v1/health`, `/v1/apps`, `/v1/apps/todo/…`) from its host half on the GUI origin under `/__agent-wechat-apps`, admitted by a per-session nonce, and stores app data in SQLite through `node:sqlite` (`${DSH_HOME}/agent-wechat/apps.db`, override with `AGENT_WECHAT_APPS_DB`). Todo items are scoped per server, account and conversation. Outside DSH the apps client keeps its upstream behaviour (desktop command, or `VITE_APPS_SERVICE_URL` in a browser).

## 0.2.0

- Extracted from `agent-wechat/packages/dsh-agent-wechat-client-ui` into standalone repository `dsh-agent-wechat-client`, synced with `@agent-wechat/client-ui` 0.19.1 and vendored `@agent-wechat/shared` 3.11.0. `lib/` is committed, so an install from GitHub arrives built and needs no build permission.

### Minor Changes

- [`239bd86`](https://github.com/thisnick/agent-wechat/commit/239bd8668a07dc534ef0b2646057d4ac3eb0190f) Thanks [@atorber](https://github.com/atorber)! - Add a DeepSeek Harness plugin that hosts the client UI in a panel: the sidebar entry opens a main panel running the app unchanged (connect form, chat, calls, media), with page-level styling scoped to the panel and a same-origin bridge so the panel can reach a local hub that sends no CORS headers. The panel now connects automatically to the desktop app's hub using its configured endpoint and DSH's `WECHAT_DAEMON_TOKEN` credential, injected server-side so the secret stays out of page JavaScript, and falls back to the manual connect form when either is missing.
