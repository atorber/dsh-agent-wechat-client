/**
 * Marks this bundle as the embedded (plugin) evaluation of the agent-wechat
 * client app.
 *
 * This module must be imported before the app entry: within the bundled
 * output the import graph is evaluated in depth-first order, so this flag is
 * set before `app/src/main.tsx` runs and its
 * standalone DOM mount (guarded on this flag) is skipped. The plugin mounts
 * the app's `<Root />` into its own panel instead.
 */
(globalThis as { __AGENT_WECHAT_EMBEDDED__?: boolean }).__AGENT_WECHAT_EMBEDDED__ = true;
