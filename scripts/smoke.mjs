#!/usr/bin/env node
/**
 * Smoke test for the built client bundle.
 *
 * Loads lib/client.js the way the DSH Web GUI module loader does, then checks
 * that the registration, the exported plugin contract and the stylesheet are
 * all intact without a browser. Exits non-zero on the first failed check.
 */
import { readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";

const PLUGIN_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const require = createRequire(join(PLUGIN_ROOT, "package.json"));
const source = readFileSync(join(PLUGIN_ROOT, "lib", "client.js"), "utf8");

let registration;
globalThis.window = { __ModuleLoader__: { load: (value) => { registration = value } } };

// The host's static module table; anything else must not be required.
const EXTERNALS = new Set(["react", "react/jsx-runtime", "react-dom", "react-dom/client"]);
const requested = new Set();
const hostRequire = (id) => {
  if (!EXTERNALS.has(id)) throw new Error(`bundle required a module the host does not provide: ${id}`);
  requested.add(id);
  return require(id);
};

new Function("require", "module", "exports", source)(hostRequire, { exports: {} }, {});

const failures = [];
const check = (ok, message) => { if (!ok) failures.push(message) };

check(registration !== undefined, "bundle did not call __ModuleLoader__.load");
const expectedId = JSON.parse(readFileSync(join(PLUGIN_ROOT, "package.json"), "utf8")).name;
check(registration.id === expectedId, `registration id ${registration.id} !== ${expectedId}`);
check(typeof registration.factory === "function", "registration has no factory");
check(typeof registration.meta === "function", "registration has no meta");

const definition = registration.factory(hostRequire);
check(Array.isArray(definition.inject), "client half exports no inject list");
check(definition.inject.includes("slots"), "client half does not inject 'slots'");
check(typeof definition.apply === "function", "client half exports no apply");

// apply() must register the panel and its sidebar entry into the host slots,
// wrapped in slots.inject so it re-runs when the owner remounts.
const calls = [];
const ctx = {
  slots: {
    inject: (key, setup) => { calls.push({ kind: "inject", key }); setup() },
    register: (options, component) => { calls.push({ kind: "register", options, component }) },
  },
};
definition.apply(ctx);
const injected = calls.filter((c) => c.kind === "inject").map((c) => c.key);
check(injected.includes("main"), "apply did not inject into 'main'");
check(injected.includes("sidebar.panellist"), "apply did not inject into 'sidebar.panellist'");
const registered = calls.filter((c) => c.kind === "register");
const main = registered.find((c) => c.options.name === "main");
const sidebar = registered.find((c) => c.options.name === "sidebar.panellist");
check(main !== undefined, "apply did not register the main panel");
check(sidebar !== undefined, "apply did not register the sidebar entry");
if (main) {
  check(typeof main.options.key === "string" && main.options.key !== "", "main panel registered without a key");
  check(typeof main.component === "function", "main panel registered without a component");
}
if (sidebar) {
  check(typeof sidebar.options.id === "string" && sidebar.options.id !== "", "sidebar entry registered without an id");
  check(typeof sidebar.options.label === "string" && sidebar.options.label !== "", "sidebar entry registered without a label");
  check(typeof sidebar.options.order === "number", "sidebar entry registered without an order");
  check(typeof sidebar.component === "function", "sidebar entry registered without a component");
}
if (main && sidebar) check(main.options.key === sidebar.options.id, "panel key and sidebar id differ");

const meta = registration.meta();
check(meta !== null && typeof meta === "object", "meta() returned no object");
const stylesheets = meta?.stylesheets ?? {};
const paths = Object.keys(stylesheets);
check(paths.length > 0, "meta() declares no stylesheet");
for (const path of paths) {
  const text = stylesheets[path].text();
  check(typeof text === "string" && text.trim().length > 0, `stylesheet ${path} is empty`);
  check(text.includes(".dsh-wechat-app"), `stylesheet ${path} does not scope the app host`);
}

// No React of our own: a second React would break the host reconciler.
check(!source.includes("throwInvalidHookError"), "bundle ships its own React copy");
check(requested.has("react"), "bundle never required the host React");

if (failures.length) {
  for (const failure of failures) console.error(`FAIL ${failure}`);
  process.exit(1);
}
console.log(
  `smoke ok: id=${registration.id} inject=${definition.inject.join(",")} ` +
    `panel=${main.options.key} label=${sidebar.options.label} order=${sidebar.options.order} ` +
    `externals=${[...requested].sort().join(",")} stylesheets=${paths.join(",")}`,
);
