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
pnpm test                       # run offline bundle, CSS scope and bridge checks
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
connect form.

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
