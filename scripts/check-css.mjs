/**
 * Debug aid for the CSS scoping: prints the `body` and `#root` rules left in
 * the built bundle's stylesheet. `css-scope.mjs` re-roots those onto the plugin
 * host, so a rule printed here is one it missed and the host page would take.
 *
 * Informational only; `check-scope.mjs` is the check that fails the build.
 */
import { readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const source = readFileSync(join(root, "lib", "client.js"), "utf8");

// Load the bundle the way the DSH Web GUI module loader does (see smoke.mjs).
let registration;
globalThis.window = { __ModuleLoader__: { load: (entry) => (registration = entry) } };
new Function("window", source)(globalThis.window);
if (!registration) throw new Error("bundle did not register with the module loader");

const css = Object.values(registration.meta().stylesheets)
  .map((sheet) => sheet.text())
  .join("\n");
console.log(`css length: ${css.length}`);
for (const [label, pattern] of [
  ["body", /(?<![\w-])body\s*\{[^}]*\}/g],
  ["#root", /(?<![\w-])#root\s*\{[^}]*\}/g],
]) {
  for (const [index, rule] of (css.match(pattern) ?? []).entries()) {
    console.log(`${label}#${index}: ${rule.replace(/\s+/g, " ")}`);
  }
}
