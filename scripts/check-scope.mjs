/** Reports whether the built bundle still carries page-global CSS rules. */
import { readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const source = readFileSync(join(root, "lib", "client.js"), "utf8");

let registration;
globalThis.window = { __ModuleLoader__: { load: (entry) => (registration = entry) } };
new Function("window", source)(globalThis.window);
if (!registration) throw new Error("bundle did not register with the module loader");

const sheets = registration.meta().stylesheets;
const css = Object.values(sheets).map((sheet) => sheet.text()).join("\n");

/** Selectors that would still reach the host document. */
const globalSelectors = [];
for (const match of css.matchAll(/(^|\})\s*([^{}@]+)\{([^{}]*)\}/g)) {
  const selectorList = match[2].split(",").map((part) => part.replace(/\/\*[\s\S]*?\*\//g, "").trim());
  // The light palette is repeated on `body` (paired with the host selector) so
  // that dialogs and menus portaled to document.body keep the app's tokens.
  // Any other page-level selector is a leak into the host document.
  const paletteBody = selectorList.includes(".dsh-wechat-app") &&
    match[3].split(";").every((declaration) => declaration.trim() === "" || declaration.trim().startsWith("--"));
  for (const selector of selectorList) {
    if (!/^(html|body|:root)(?![\w-])/.test(selector) && selector !== "*") continue;
    if (selector === "body" && paletteBody) continue;
    globalSelectors.push(selector);
  }
}
if (globalSelectors.length) {
  console.error(`unscoped page selectors: ${[...new Set(globalSelectors)].join(" | ")}`);
  process.exit(1);
}

const report = {
  sheets: Object.keys(sheets),
  bytes: css.length,
  hostPrefix: (css.match(/\.dsh-wechat-app\b/g) ?? []).length,
  panelHeight: (css.match(/var\(--dsh-wechat-panel-height, 100dvh\)/g) ?? []).length,
  // Every `100dvh` must be the fallback inside that variable, never a bare value.
  bareDvh:
    (css.match(/100dvh/g) ?? []).length -
    (css.match(/var\(--dsh-wechat-panel-height, 100dvh\)/g) ?? []).length,
};
if (report.bareDvh !== 0) {
  console.error(`css-scope: ${report.bareDvh} bare 100dvh declaration(s) left`);
  process.exit(1);
}
console.log(`css-scope ok: ${JSON.stringify(report)}`);
