# dsh-agent-wechat-client

## 0.2.0

- Extracted from `agent-wechat/packages/dsh-agent-wechat-client-ui` into standalone repository `dsh-agent-wechat-client`, synced with `@agent-wechat/client-ui` 0.19.1 and vendored `@agent-wechat/shared` 3.11.0. `lib/` is committed, so an install from GitHub arrives built and needs no build permission.

### Minor Changes

- [`239bd86`](https://github.com/thisnick/agent-wechat/commit/239bd8668a07dc534ef0b2646057d4ac3eb0190f) Thanks [@atorber](https://github.com/atorber)! - Add a DeepSeek Harness plugin that hosts the client UI in a panel: the sidebar entry opens a main panel running the app unchanged (connect form, chat, calls, media), with page-level styling scoped to the panel and a same-origin bridge so the panel can reach a local hub that sends no CORS headers. The panel now connects automatically to the desktop app's hub using its configured endpoint and DSH's `WECHAT_DAEMON_TOKEN` credential, injected server-side so the secret stays out of page JavaScript, and falls back to the manual connect form when either is missing.
