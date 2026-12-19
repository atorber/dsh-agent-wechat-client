# dsh-agent-wechat-client

DeepSeek Harness plugin that hosts the `agent-wechat` client UI in a dedicated
main panel, with a sidebar entry that opens it. The panel runs a full copy of the
app in `app/`; its connect flow, routing, caches and chat features are unchanged.

This is a standalone repository. `vendor/agent-wechat-shared` carries the
`@agent-wechat/shared` package the app imports, and `esbuild` is a local
devDependency, so building does not require the agent-wechat monorepo.

## Development

```sh
pnpm install                    # link the vendored shared package and install deps
pnpm build:shared               # compile vendor/agent-wechat-shared/dist (if src changed)
pnpm build                      # emit lib/client.js and lib/index.js
pnpm test                       # run offline bundle, CSS scope, bridge and apps checks
node scripts/test-hub-proxy.mjs # host bridge against a real hub
pnpm typecheck                  # type-check the copied app sources
```

`lib/client.js` is the DSH module-loader bundle (app code plus its CSS in
`meta.stylesheets`); React, React DOM and the JSX runtime stay external so the
app shares the GUI's renderer. Every other dependency is bundled.

## Keeping the app copy current

`app/` is a copy of the upstream `packages/client-ui`, kept here so the plugin
can bundle the app without changing the upstream source. `scripts/sync-app.mjs`
copies the upstream files and re-applies the plugin's edits: the panel's DOM root
and onboarding class, the automatic desktop-hub connection, and the bridged
connect form. The apps client gets one more edit: it talks to the host half's
apps service when the page carries the bridge global (`app/src/apps-bridge.ts`,
a file this repository owns rather than copies).

The script resolves the upstream checkout in this order:

1. `--upstream <dir>` on the command line;
2. the `AGENT_WECHAT_ROOT` environment variable (the monorepo root);
3. `../agent-wechat` beside this repository.

When the upstream checkout changes, refresh the copy and commit both it and any
updated anchors in the sync script. When the resolved upstream directory is an
`agent-wechat` checkout with `packages/shared` (or has a sibling `shared`
package), `pnpm sync` also syncs `vendor/agent-wechat-shared` (`package.json`,
`tsconfig.json`, `src/`) and recompiles `vendor/agent-wechat-shared/dist/`:

```sh
pnpm sync          # refresh app/ (and vendor/agent-wechat-shared) and re-apply edits
pnpm sync:check    # verify app/ and vendor/agent-wechat-shared match upstream
pnpm typecheck     # type-check the copied sources
```

`sync:check` reads only the two trees and fails when the copy has drifted. Do not
run a repository-wide formatter over `app/` — the copy must stay byte-identical
to upstream so future syncs produce no noise; format only the plugin's own files
under `src/` and `scripts/`.

## Connecting to a hub

The hub (`wechat-api`) sends no CORS headers and its call sockets compare
`Origin` with `Host`, so a page served by the GUI cannot reach a hub on another
port. The plugin therefore bridges traffic through the GUI origin:

- the host half registers `POST|GET /__agent-wechat-hub` (HTTP) and
  `/__agent-wechat-hub/ws` (one WebSocket tunnel) and injects
  `__AGENT_WECHAT_HUB_PROXY__` into the page;
- the client half (`app/src/hub-bridge.ts`) rewrites hub URLs onto those routes;
- both routes accept loopback targets only, `/v1/` paths only, and require the
  per-session nonce from that injected descriptor.

### Automatic connection to the desktop hub

When the DSH Host finds the desktop app's settings, the panel opens already
connected to the same hub as the desktop app — no address or access key to type:

- the Host reads the active `endpoint` from
  `%APPDATA%\io.github.thisnick.agent-wechat\settings\desktop.json` (`XDG_CONFIG_HOME`
  on Linux/macOS) and publishes it in the injected descriptor;
- the client connects with the placeholder token `desktop-native-session`; the
  Host replaces that placeholder with the real owner token from DSH's
  `WECHAT_DAEMON_TOKEN` credential before forwarding any request, so the secret
  never reaches page JavaScript;
- the token is resolved on every request, so rotating the credential takes
  effect without a restart. The desktop app's own keyring is never touched.

If the desktop settings or the credential are missing, the panel falls back to
the manual connect form, which still defaults to `http://127.0.0.1:6174`.
Outside DSH the global is absent and everything behaves as before.

### Remembered connection

After a successful connect the panel keeps the hub address and access key in
this browser's storage (`localStorage`, key `agentwechat-hub-connection`), so a
later visit opens that hub without asking again. A saved connection takes
precedence over the desktop session above. The connect form — first run and
Settings → Hubs — is prefilled from the saved values, so changing the address
or the access key is a matter of editing the field and connecting; the new
values are saved when that succeeds.

## Apps and the apps service

The chat's docked side panel hosts upstream's apps (`app/src/apps/`): an
assistant entry, a Daily report app, a Todo app with a panel and a message-menu
action, and entries for links, files and notes. Todo needs a backend, and a page served by the GUI
cannot reach a separate process, so the plugin serves the apps API itself:

- the host half (`src/host/apps-service.ts`) registers the anonymous prefix route
  `/__agent-wechat-apps` and injects `__AGENT_WECHAT_APPS__` (the `http` prefix and
  a per-session `nonce`) into the page. It answers `/v1/health` and `/v1/apps`
  itself and dispatches `/v1/apps/<id>/…` to the app modules in `src/host/`,
  currently `apps-todo.ts`, `apps-assistant.ts` and `apps-report.ts`;
- the client half sends every request to that same-origin prefix with the nonce
  header instead of a bearer token;
- storage is SQLite through Node's built-in `node:sqlite`:
  `${DSH_HOME}/agent-wechat/apps.db` (override with `AGENT_WECHAT_APPS_DB`), in
  WAL mode, with one migration table (`app_migrations`) and per-app migrations;
- every route is scoped to `serverId`, `accountId` and `threadId`, so a
  conversation only ever sees its own items.

Outside DSH the injected global is absent and the client behaves as upstream
does: the desktop shell's `apps_service_request` command, or
`VITE_APPS_SERVICE_URL` in a browser.

`node scripts/test-apps-service.mjs` drives the host routes over real HTTP
against a temporary database, and `node scripts/test-apps-bridge.mjs` bundles
the browser modules with stubbed Tauri hosts to check the bridge wiring. Both
run as part of `pnpm test`.

### AI assistant

`app/src/apps/assistant/` adds the AI Assistant entry to the side panel. Every
WeChat chat keeps its own list of DSH sessions under
`${DSH_HOME}/agent-wechat/assistant/workspace`; the host answers tool approvals
and `ask_user_question` prompts from the panel. A new conversation is named
after the chat it was started in — `与<name>的对话` for a private chat and
`群聊<name>对话` for a group chat — and the DSH session is renamed to the same
title so DSH's own session list shows it too.

### Daily report

`app/src/apps/report/` adds a Daily report entry to the panel. It collects the
current account's chat messages of one local calendar day — private chats and
group chats, with recalled messages, tombstones and messages without readable
text skipped — and posts them to the host's `/v1/apps/report/reports/:day/generate`
route. Group messages carry the group's name and, where the host knows it, the
sender's display name. The host builds a chat log (`### 与 X 的私聊` /
`### 群聊「X」`) and asks a fresh DSH session (in
`${DSH_HOME}/agent-wechat/report/workspace`) for a Chinese Markdown report with
`## 今日总结` and `## 关键内容` sections. Report sessions refuse tool approvals
and questions, so the model only sees the digest it was given. The report is
stored per server, account, day and chat in the apps database; generating the
same day again hands the previous text back to the model to update. The panel
keeps a day selector for older reports (read-only).

A report is bound to its chat like a todo item: a private or group chat's side
panel sends that chat's `threadId` and name (and `kind`), only that chat's
messages are sent, and the prompt names the chat. Without a `threadId` the
report covers every chat of the account; `kind=direct|group` limits the digest
and prompt to that kind of chat. Reports store a `kind` (`all`, `direct` or
`group`) next to `threadId`; the list route accepts `threadId` and `kind`
filters and the single-day route accepts the thread scope. The workplace's
Daily report app offers today's all-chats report and splits its list into
全部 / 总日报 / 私聊日报 / 群日报 tabs; every row shows the report's first prose
line as a one-line preview and links back to its chat.

The report view renders 一句话总结 / 重点内容 / 可能待办 as separate sections.
Each possible todo has a 加入待办 button that adds it to the Todo app: the
report's chat for a chat report, or the workplace's to-do list
(`__workplace__`) for the all-chats report. The todo's `sourceMessageId` is
`report:<day>:<hash>`, so the same candidate is added only once. Reports saved
in the older `今日总结` / `关键内容` format still render.

`node scripts/test-apps-report.mjs` drives the host routes with a fake
`sessionController` and bundles the digest collector to check the private and
group chat scopes; it also checks the structured prompt and the section parser.

## Install

Install the plugin into a DSH profile straight from GitHub:

```sh
dsh plugin --profile web add github:atorber/dsh-agent-wechat-client
```

`lib/` is committed, so a Git install arrives built and needs no build
permission. To run a local checkout instead, build it first: the profile links
the directory and resolves `lib/` from it.

```sh
pnpm install
pnpm build                                   # emit lib/client.js and lib/index.js
dsh plugin --profile web add link:/absolute/path/to/dsh-agent-wechat-client
```
