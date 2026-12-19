# dsh-agent-wechat-client

## Unreleased

### Minor Changes

- Assistant side-panel app: chat with a real DSH session per WeChat thread. The Host serves upstream's `/v1/apps/assistant` API in-process on `ctx.sessionController` (no child `dsh` process), keeps the timeline in the apps SQLite database, and answers tool approvals and `ask_user_question` prompts from the panel via listeners on the session's Agent. Sessions run in `${DSH_HOME}/agent-wechat/assistant/workspace` with the profile's default model and full tool set; every approval is asked in the panel.

- The chat side panel's apps now work inside the DSH panel. The plugin serves the apps API (`/v1/health`, `/v1/apps`, `/v1/apps/todo/…`) from its host half on the GUI origin under `/__agent-wechat-apps`, admitted by a per-session nonce, and stores app data in SQLite through `node:sqlite` (`${DSH_HOME}/agent-wechat/apps.db`, override with `AGENT_WECHAT_APPS_DB`). Todo items are scoped per server, account and conversation. Outside DSH the apps client keeps its upstream behaviour (desktop command, or `VITE_APPS_SERVICE_URL` in a browser).

## 0.2.0

- Extracted from `agent-wechat/packages/dsh-agent-wechat-client-ui` into standalone repository `dsh-agent-wechat-client`, synced with `@agent-wechat/client-ui` 0.19.1 and vendored `@agent-wechat/shared` 3.11.0. `lib/` is committed, so an install from GitHub arrives built and needs no build permission.

### Minor Changes

- [`239bd86`](https://github.com/thisnick/agent-wechat/commit/239bd8668a07dc534ef0b2646057d4ac3eb0190f) Thanks [@atorber](https://github.com/atorber)! - Add a DeepSeek Harness plugin that hosts the client UI in a panel: the sidebar entry opens a main panel running the app unchanged (connect form, chat, calls, media), with page-level styling scoped to the panel and a same-origin bridge so the panel can reach a local hub that sends no CORS headers. The panel now connects automatically to the desktop app's hub using its configured endpoint and DSH's `WECHAT_DAEMON_TOKEN` credential, injected server-side so the secret stays out of page JavaScript, and falls back to the manual connect form when either is missing.
