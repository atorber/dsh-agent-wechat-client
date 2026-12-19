/** Focused tests for the CSS panel-scope rewrite (`css-scope.mjs`). */
import { adaptCssToPanel } from "./css-scope.mjs";

const cases = [
  // Page-level selectors are re-rooted; the host keeps its own document.
  ["body {\n  height: 100dvh;\n  overflow: hidden;\n}", ".dsh-wechat-app {\n  height: var(--dsh-wechat-panel-height, 100dvh);\n  overflow: hidden;\n}"],
  // The `:root` palette also lands on `body` so portaled dialogs and menus, which
  // mount there rather than inside the host element, keep their tokens.
  [":root {\n  --ink: #302f31;\n}", ".dsh-wechat-app, body {\n  --ink: #302f31;\n}"],
  // A section banner comment that follows the previous rule must not hide the page-level selector.
  [
    "}\n\n/* app/src/style.css */\n:root {\n  --ink: #302f31;\n}\nbody {\n  margin: 0;\n}\n",
    "}\n\n/* app/src/style.css */\n.dsh-wechat-app, body {\n  --ink: #302f31;\n}\n.dsh-wechat-app {\n  margin: 0;\n}\n",
  ],
  ["html,body,#root{height:100%;margin:0}", ".dsh-wechat-app,#root{height:100%;margin:0}"],
  [":root[data-palette=\"rose\"] .card { color: red; }", ".dsh-wechat-app[data-palette=\"rose\"] .card { color: red; }"],
  // Attribute-qualified `:root` selectors stay host-only: they never describe the palette.
  [":root[data-chat-font-size=\"small\"] {\n  --chat-font-size: 12px;\n}", ".dsh-wechat-app[data-chat-font-size=\"small\"] {\n  --chat-font-size: 12px;\n}"],
  ["body.dark .rail { background: #000; }", ".dsh-wechat-app.dark .rail { background: #000; }"],
  ["body .rail { color: red; }", ".dsh-wechat-app .rail { color: red; }"],
  // A bare `*` reset only applies inside the host subtree.
  ["* {\n  box-sizing: border-box;\n}", ".dsh-wechat-app, .dsh-wechat-app * {\n  box-sizing: border-box;\n}"],
  // Declarations, at-rule preludes and comments that mention `body` are untouched.
  [".message-body { padding: 22px; }", ".message-body { padding: 22px; }"],
  ["/* body { color: red } */\n.shell { height: 100dvh; }", "/* body { color: red } */\n.shell { height: var(--dsh-wechat-panel-height, 100dvh); }"],
  ["@media (prefers-reduced-motion: reduce) {\n  * {\n    transition: none !important;\n  }\n}", "@media (prefers-reduced-motion: reduce) {\n  .dsh-wechat-app, .dsh-wechat-app * {\n    transition: none !important;\n  }\n}"],
  ["@media (max-width: 760px) {\n  .onboarding-active { background: #fafaf8; }\n}", "@media (max-width: 760px) {\n  .onboarding-active { background: #fafaf8; }\n}"],
  ["@import url(\"x.css\");\n.a{color:red}", "@import url(\"x.css\");\n.a{color:red}"],
  // Attribute/descendant selectors whose type name merely starts with `body`.
  [".body-row { display: flex; }", ".body-row { display: flex; }"],
  ["bodyguard { color: red; }", "bodyguard { color: red; }"],
  // Existing panel-scope rules stay as they are.
  [".dsh-wechat-app-slot {\n  height: 100dvh;\n}", ".dsh-wechat-app-slot {\n  height: var(--dsh-wechat-panel-height, 100dvh);\n}"],
];

let failed = 0;
for (const [input, expected] of cases) {
  const actual = adaptCssToPanel(input);
  if (actual !== expected) {
    failed++;
    console.error(`FAIL\n  input:    ${JSON.stringify(input)}\n  expected: ${JSON.stringify(expected)}\n  actual:   ${JSON.stringify(actual)}`);
  }
}
if (failed) {
  console.error(`css-scope: ${failed}/${cases.length} cases failed`);
  process.exit(1);
}
console.log(`css-scope ok: ${cases.length} cases`);
