#!/usr/bin/env node
/**
 * Exercises the browser half of the plugin's apps bridge outside a browser.
 *
 * The panel's apps client is bundled exactly as the app ships it, with the
 * Tauri host modules replaced by stubs, and driven against a recording `fetch`.
 * This covers what the plugin adds on top of the upstream client: the DSH bridge
 * global resolves to a same-origin base URL, and the session nonce replaces the
 * bearer token. It also pins the behaviour the plugin must not break (plain
 * browser configuration, desktop IPC, error mapping).
 *
 * Usage: node scripts/test-apps-bridge.mjs
 */
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const PLUGIN_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const ORIGIN = "http://127.0.0.1:3080";
const BRIDGE = { http: "/__agent-wechat-apps", nonce: "nonce-1" };
const NONCE_HEADER = "x-agent-wechat-apps-nonce";

/** Locate a usable esbuild installation from this package's node_modules. */
async function loadEsbuild() {
  try {
    const mod = await import("esbuild");
    return mod.default ?? mod;
  } catch {
    const store = join(PLUGIN_ROOT, "node_modules", ".pnpm");
    if (!existsSync(store)) throw new Error("esbuild not found; run `pnpm install` first");
    const candidates = readdirSync(store)
      .filter((name) => /^esbuild@\d/.test(name))
      .map((name) => ({
        name,
        version: name.slice(name.indexOf("@") + 1).split("_")[0],
        path: join(store, name, "node_modules", "esbuild", "package.json"),
      }))
      .filter((entry) => existsSync(entry.path))
      .sort((a, b) => compareVersions(b.version, a.version));
    if (!candidates.length) throw new Error("esbuild not found; run `pnpm install` first");
    const pkg = JSON.parse(readFileSync(candidates[0].path, "utf8"));
    const mod = await import(pathToFileURL(join(dirname(candidates[0].path), pkg.main ?? "lib/main.js")).href);
    return mod.default ?? mod;
  }
}

function compareVersions(a, b) {
  const parse = (v) => v.split(".").map((n) => Number.parseInt(n, 10) || 0);
  const [aa, bb] = [parse(a), parse(b)];
  const width = Math.max(aa.length, bb.length);
  for (let i = 0; i < width; i += 1) {
    const diff = (aa[i] ?? 0) - (bb[i] ?? 0);
    if (diff !== 0) return diff;
  }
  return 0;
}

/**
 * Replaces the modules a browser page cannot load here: the Tauri API and the
 * desktop shell. Both read test-controlled globals so one bundle can serve the
 * browser and the desktop branch.
 */
const hostStubs = {
  name: "host-stubs",
  setup(build) {
    build.onResolve({ filter: /^@tauri-apps\// }, (args) => ({ path: args.path, namespace: "host-stub" }));
    build.onResolve({ filter: /^\.\.\/desktop\.ts$/ }, () => ({ path: "desktop.ts", namespace: "host-stub" }));
    build.onLoad({ filter: /.*/, namespace: "host-stub" }, (args) => {
      if (args.path === "desktop.ts") {
        return { contents: "export const desktop = globalThis.__TEST_DESKTOP__ === true;", loader: "js" };
      }
      if (args.path === "@tauri-apps/api/core") {
        return {
          contents: [
            "export const invoke = (...args) => globalThis.__TEST_INVOKE__(...args);",
            "export const isTauri = () => globalThis.__TEST_DESKTOP__ === true;",
            "export class Channel { constructor() { this.onmessage = null; } }",
          ].join("\n"),
          loader: "js",
        };
      }
      return { contents: "export const listen = async () => () => {};", loader: "js" };
    });
  },
};

const outDir = mkdtempSync(join(tmpdir(), "apps-bridge-"));
const esbuild = await loadEsbuild();

/** Bundle one browser module and import the result. */
async function loadBrowserModule(entry, name, define) {
  const out = await esbuild.build({
    entryPoints: [join(PLUGIN_ROOT, entry)],
    bundle: true,
    write: false,
    format: "esm",
    platform: "browser",
    target: "es2022",
    plugins: [hostStubs],
    define,
  });
  const file = join(outDir, name);
  writeFileSync(file, out.outputFiles[0].text, "utf8");
  return import(pathToFileURL(file).href);
}

const failures = [];
function check(name, ok, detail = "") {
  if (ok) console.log(`ok   ${name}`);
  else {
    console.log(`FAIL ${name}${detail ? ` — ${detail}` : ""}`);
    failures.push(name);
  }
}

const json = (payload, status = 200) =>
  new Response(JSON.stringify(payload), { status, headers: { "content-type": "application/json" } });

/** Swap in a recording `fetch`; the caller restores the original. */
function recordFetch(handler) {
  const calls = [];
  const original = globalThis.fetch;
  globalThis.fetch = async (url, init) => {
    calls.push({ url: String(url), init: init ?? {} });
    return handler(String(url), init ?? {});
  };
  return { calls, restore: () => (globalThis.fetch = original) };
}

const headerOf = (init, name) => new Headers(init.headers ?? {}).get(name);
const settled = (promise) => promise.then((value) => ({ value }), (error) => ({ error }));

try {
  // --- the bridge module -----------------------------------------------------
  const bridge = await loadBrowserModule("app/src/apps-bridge.ts", "apps-bridge.mjs");
  Object.defineProperty(globalThis, "location", { value: { origin: ORIGIN }, configurable: true, writable: true });

  delete globalThis.__AGENT_WECHAT_APPS__;
  check("no bridge global means no proxy", bridge.appsProxy() === undefined && bridge.appsBridgeTarget() === undefined);

  globalThis.__AGENT_WECHAT_APPS__ = { ...BRIDGE };
  const proxy = bridge.appsProxy();
  check("the bridge global is read", proxy?.http === BRIDGE.http && proxy?.nonce === BRIDGE.nonce, JSON.stringify(proxy));
  const target = bridge.appsBridgeTarget();
  check(
    "the bridge resolves to the GUI origin",
    target?.baseUrl === `${ORIGIN}${BRIDGE.http}` && target?.nonce === BRIDGE.nonce,
    JSON.stringify(target),
  );

  for (const [name, value] of [
    ["null", null],
    ["an empty object", {}],
    ["a missing nonce", { http: BRIDGE.http }],
    ["a numeric path", { http: 1, nonce: BRIDGE.nonce }],
    ["a numeric nonce", { http: BRIDGE.http, nonce: 2 }],
  ]) {
    globalThis.__AGENT_WECHAT_APPS__ = value;
    check(
      `a bridge global with ${name} is ignored`,
      bridge.appsProxy() === undefined && bridge.appsBridgeTarget() === undefined,
    );
  }

  // --- the apps client on the bridge ----------------------------------------
  const { AppsClient, AppsServiceError } = await loadBrowserModule("app/src/apps/client.ts", "apps-client.mjs");
  const client = new AppsClient();
  const scope = { serverId: "s1", accountId: "a1", threadId: "t1" };

  globalThis.__AGENT_WECHAT_APPS__ = { ...BRIDGE };
  let recorded = recordFetch(() => json({ items: [{ id: "1" }] }));
  const listed = await client.request("GET", `/v1/apps/todo/items?serverId=${scope.serverId}&accountId=${scope.accountId}`);
  const [get] = recorded.calls;
  recorded.restore();
  check(
    "a GET goes to the bridge on the GUI origin",
    get?.url === `${ORIGIN}${BRIDGE.http}/v1/apps/todo/items?serverId=s1&accountId=a1` && get.init.method === "GET",
    get?.url,
  );
  check("a GET carries the session nonce", headerOf(get?.init ?? {}, NONCE_HEADER) === BRIDGE.nonce);
  check(
    "a GET sends no bearer token, no content type and no body",
    headerOf(get?.init ?? {}, "authorization") === null &&
      headerOf(get?.init ?? {}, "content-type") === null &&
      get?.init.body === undefined,
  );
  check("a GET returns the parsed body", listed?.items?.[0]?.id === "1", JSON.stringify(listed));

  const draft = { text: "buy milk", scope };
  recorded = recordFetch(() => json({ item: { id: "2" } }, 201));
  await client.request("POST", "/v1/apps/todo/items", draft);
  const [post] = recorded.calls;
  recorded.restore();
  check(
    "a POST sends JSON",
    post?.init.method === "POST" &&
      post.init.body === JSON.stringify(draft) &&
      headerOf(post.init, "content-type") === "application/json",
    String(post?.init.body),
  );
  check("a POST also carries the nonce", headerOf(post?.init ?? {}, NONCE_HEADER) === BRIDGE.nonce);

  recorded = recordFetch(() => new Response(null, { status: 204 }));
  const removed = await client.request("DELETE", "/v1/apps/todo/items/1");
  recorded.restore();
  check("an empty response is undefined", removed === undefined, JSON.stringify(removed));

  recorded = recordFetch(() => json({ error: { code: "bad_request", message: "text cannot be empty" } }, 400));
  const rejected = (await settled(client.request("POST", "/v1/apps/todo/items", { text: "" }))).error;
  recorded.restore();
  check(
    "a JSON error becomes an AppsServiceError",
    rejected instanceof AppsServiceError &&
      rejected.code === "bad_request" &&
      rejected.status === 400 &&
      rejected.message === "text cannot be empty",
    String(rejected),
  );

  recorded = recordFetch(() => new Response("agent-wechat-apps: forbidden", { status: 403 }));
  const refused = (await settled(client.request("GET", "/v1/health"))).error;
  recorded.restore();
  check(
    "a plain-text error keeps its body",
    refused instanceof AppsServiceError && refused.code === "unknown" && refused.status === 403 && refused.message === "agent-wechat-apps: forbidden",
    String(refused),
  );

  recorded = recordFetch(() => {
    throw new TypeError("fetch failed");
  });
  const offline = (await settled(client.request("GET", "/v1/health"))).error;
  recorded.restore();
  check(
    "a transport failure is unavailable",
    offline instanceof AppsServiceError && offline.code === "unavailable" && offline.status === 0 && offline.message === "fetch failed",
    String(offline),
  );

  // --- without the bridge ---------------------------------------------------
  delete globalThis.__AGENT_WECHAT_APPS__;
  recorded = recordFetch(() => json({ status: "ok" }));
  await client.request("GET", "/v1/health");
  const [direct] = recorded.calls;
  recorded.restore();
  check(
    "without the bridge the client keeps its own endpoint",
    direct?.url === "http://127.0.0.1:6180/v1/health" &&
      headerOf(direct.init, "authorization") === null &&
      headerOf(direct.init, NONCE_HEADER) === null,
    direct?.url,
  );

  // --- configured browser values, and the bridge taking precedence ----------
  const configured = await loadBrowserModule("app/src/apps/client.ts", "apps-client-env.mjs", {
    "import.meta.env": '{"VITE_APPS_SERVICE_URL":" http://127.0.0.1:6180/ ","VITE_APPS_SERVICE_TOKEN":" tok "}',
  });
  recorded = recordFetch(() => json({ status: "ok" }));
  await new configured.AppsClient().request("GET", "/v1/health");
  const [envCall] = recorded.calls;
  recorded.restore();
  check(
    "configured env values are trimmed",
    envCall?.url === "http://127.0.0.1:6180/v1/health" && headerOf(envCall.init, "authorization") === "Bearer tok",
    envCall?.url,
  );

  globalThis.__AGENT_WECHAT_APPS__ = { ...BRIDGE };
  recorded = recordFetch(() => json({ status: "ok" }));
  await new configured.AppsClient().request("GET", "/v1/health");
  const [bridged] = recorded.calls;
  recorded.restore();
  check(
    "the bridge overrides configured env values",
    bridged?.url === `${ORIGIN}${BRIDGE.http}/v1/health` &&
      headerOf(bridged.init, "authorization") === null &&
      headerOf(bridged.init, NONCE_HEADER) === BRIDGE.nonce,
    bridged?.url,
  );

  // --- inside the desktop shell ---------------------------------------------
  globalThis.__TEST_DESKTOP__ = true;
  const native = await loadBrowserModule("app/src/apps/client.ts", "apps-client-desktop.mjs");
  const invoked = [];
  globalThis.__TEST_INVOKE__ = async (command, args) => {
    invoked.push({ command, args });
    return { status: 200, body: JSON.stringify({ status: "ok" }) };
  };
  recorded = recordFetch(() => json({ status: "wrong" }));
  const viaIpc = await new native.AppsClient().request("POST", "/v1/apps/todo/items", draft);
  recorded.restore();
  check(
    "the desktop shell routes through its own command",
    invoked.length === 1 &&
      invoked[0].command === "apps_service_request" &&
      invoked[0].args?.request?.method === "POST" &&
      invoked[0].args?.request?.path === "/v1/apps/todo/items" &&
      invoked[0].args?.request?.body === JSON.stringify(draft) &&
      viaIpc?.status === "ok" &&
      recorded.calls.length === 0,
    JSON.stringify(invoked[0]),
  );

  globalThis.__TEST_INVOKE__ = async () => {
    throw new Error("command not found");
  };
  const ipcFailure = (await settled(new native.AppsClient().request("GET", "/v1/health"))).error;
  check(
    "a failed desktop command is unavailable",
    ipcFailure instanceof native.AppsServiceError && ipcFailure.code === "unavailable" && ipcFailure.message === "command not found",
    String(ipcFailure),
  );
  globalThis.__TEST_DESKTOP__ = false;
} finally {
  rmSync(outDir, { recursive: true, force: true });
}

if (failures.length) {
  console.log(`\n${failures.length} check(s) failed`);
  process.exit(1);
}
console.log("\nall apps-bridge checks passed");
