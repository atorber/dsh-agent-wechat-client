#!/usr/bin/env node
/**
 * Exercises the plugin's apps service outside DSH.
 *
 * A stand-in `ctx` records the route `applyAppsService` registers, then the
 * test drives it over real HTTP against a temporary SQLite file. This covers
 * the part that cannot be checked in the browser: it runs in the DSH server
 * process, so it is verified here before the user restarts.
 *
 * Usage: node scripts/test-apps-service.mjs
 */
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { DatabaseSync } from "node:sqlite";

const PLUGIN_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");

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
  for (let i = 0; i < Math.max(aa.length, bb.length); i++) {
    if ((aa[i] ?? 0) !== (bb[i] ?? 0)) return (aa[i] ?? 0) - (bb[i] ?? 0);
  }
  return 0;
}

/** Bundle the host module so the test imports the same code DSH will. */
async function loadHostModule() {
  const esbuild = await loadEsbuild();
  const out = await esbuild.build({
    entryPoints: [join(PLUGIN_ROOT, "src", "host", "apps-service.ts")],
    bundle: true,
    write: false,
    format: "esm",
    platform: "node",
    target: "node22",
  });
  const dir = mkdtempSync(join(tmpdir(), "apps-service-mod-"));
  const file = join(dir, "apps-service.mjs");
  writeFileSync(file, out.outputFiles[0].text, "utf8");
  return { mod: await import(pathToFileURL(file).href), cleanup: () => rmSync(dir, { recursive: true, force: true }) };
}

/** Minimal stand-in for the DSH host context. */
function fakeContext() {
  const injections = [];
  const routes = new Map();
  return {
    injections,
    routes,
    ctx: {
      on: (event, handler) => {
        if (event === "webserver/index-inject") injections.push(handler);
        return () => {};
      },
      webServer: {
        register: (route) => {
          routes.set(`${route.kind}:${route.path}`, route);
          return () => routes.delete(`${route.kind}:${route.path}`);
        },
      },
    },
  };
}

const failures = [];
function check(name, ok, detail = "") {
  if (ok) console.log(`ok   ${name}`);
  else {
    console.log(`FAIL ${name}${detail ? ` — ${detail}` : ""}`);
    failures.push(name);
  }
}

const { mod, cleanup } = await loadHostModule();
const dir = mkdtempSync(join(tmpdir(), "apps-service-"));
const servers = [];
let dispose;
try {
  const { applyAppsService, APPS_PATH, APPS_PROXY, defaultDbPath } = mod;
  const dbPath = join(dir, "apps.db");

  // --- where the database lives -------------------------------------------------
  const savedDb = process.env.AGENT_WECHAT_APPS_DB;
  const savedHome = process.env.DSH_HOME;
  process.env.AGENT_WECHAT_APPS_DB = dbPath;
  check("defaultDbPath honours AGENT_WECHAT_APPS_DB", defaultDbPath() === dbPath, defaultDbPath());
  delete process.env.AGENT_WECHAT_APPS_DB;
  process.env.DSH_HOME = join(dir, "home");
  check(
    "defaultDbPath falls back to DSH_HOME",
    defaultDbPath() === join(dir, "home", "agent-wechat", "apps.db"),
    defaultDbPath(),
  );
  if (savedDb === undefined) delete process.env.AGENT_WECHAT_APPS_DB;
  else process.env.AGENT_WECHAT_APPS_DB = savedDb;
  if (savedHome === undefined) delete process.env.DSH_HOME;
  else process.env.DSH_HOME = savedHome;

  // --- registration -------------------------------------------------------------
  const fake = fakeContext();
  dispose = applyAppsService(fake.ctx, { dbPath });
  check("registers prefix route", fake.routes.has(`prefix:${APPS_PATH}`));
  check("registers index injection", fake.injections.length === 1);
  const table = [];
  for (const inject of fake.injections) inject(table);
  const descriptor = table.find((entry) => entry.name === APPS_PROXY)?.value;
  check(
    "publishes descriptor with a nonce",
    descriptor?.http === APPS_PATH && typeof descriptor?.nonce === "string" && descriptor.nonce.length >= 16,
    JSON.stringify(descriptor),
  );

  const route = fake.routes.get(`prefix:${APPS_PATH}`);
  check("route is anonymous", route?.auth === "anonymous");

  const listen = async (handler) => {
    const server = createServer(handler);
    servers.push(server);
    await new Promise((done) => server.listen(0, "127.0.0.1", done));
    return `http://127.0.0.1:${server.address().port}`;
  };
  let origin = await listen((req, res) => {
    void route.handler(req, res);
  });
  // A web server that strips the mount prefix before calling the handler.
  const strippedOrigin = await listen((req, res) => {
    req.url = req.url.slice(APPS_PATH.length) || "/";
    void route.handler(req, res);
  });

  async function call(method, path, { query, body, raw, nonce = activeNonce, base = origin } = {}) {
    const url = new URL(`${base}${APPS_PATH}${path}`);
    for (const [key, value] of Object.entries(query ?? {})) {
      if (value !== undefined) url.searchParams.set(key, value);
    }
    const headers = {};
    if (nonce !== null) headers["x-agent-wechat-apps-nonce"] = nonce;
    let payload;
    if (raw !== undefined) {
      payload = raw;
      headers["content-type"] = "application/json";
    } else if (body !== undefined) {
      payload = JSON.stringify(body);
      headers["content-type"] = "application/json";
    }
    const response = await fetch(url, { method, headers, body: payload });
    const text = await response.text();
    let json;
    try {
      json = text ? JSON.parse(text) : undefined;
    } catch {
      json = undefined;
    }
    return { status: response.status, json, text, contentType: response.headers.get("content-type") };
  }

  const scope = { serverId: "s1", accountId: "a1", threadId: "t1" };
  const errorOf = (result) => result.json?.error ?? {};
  let activeNonce = descriptor.nonce;

  // --- admission ----------------------------------------------------------------
  const noNonce = await call("GET", "/v1/health", { nonce: null });
  check("rejects a request without a nonce", noNonce.status === 403 && noNonce.text.includes("forbidden"), noNonce.text);
  const wrongNonce = await call("GET", "/v1/health", { nonce: "nope" });
  check("rejects a wrong nonce", wrongNonce.status === 403, `${wrongNonce.status}`);
  const health = await call("GET", "/v1/health");
  check("health answers ok", health.status === 200 && health.json?.status === "ok", health.text);
  check("answers with JSON", (health.contentType ?? "").includes("application/json"), health.contentType ?? "");
  const queryNonce = await call("GET", "/v1/health", { nonce: null, query: { nonce: descriptor.nonce } });
  check("accepts the nonce as a query parameter", queryNonce.status === 200, `${queryNonce.status}`);
  const strippedHealth = await call("GET", "/v1/health", { base: strippedOrigin });
  check("works when the prefix is already stripped", strippedHealth.status === 200, `${strippedHealth.status}`);

  // --- service routes -----------------------------------------------------------
  const apps = await call("GET", "/v1/apps");
  check(
    "lists the todo, report and assistant apps",
    apps.status === 200 && apps.json?.apps?.map((app) => app.id).sort().join() === "assistant,report,todo" && apps.json.apps[0].version === "0.1.0",
    apps.text,
  );
  const wrongMethod = await call("POST", "/v1/apps", { body: {} });
  check("rejects a wrong method with 405", wrongMethod.status === 405 && errorOf(wrongMethod).code === "unknown", wrongMethod.text);
  const unknownApp = await call("GET", "/v1/apps/nope/items", { query: { accountId: "a1" } });
  check("unknown app is 404", unknownApp.status === 404 && errorOf(unknownApp).code === "not_found", unknownApp.text);
  const unknownPath = await call("GET", "/v1/apps/todo/nope");
  check("unknown app path is 404", unknownPath.status === 404, unknownPath.text);

  // --- listing ------------------------------------------------------------------
  const empty = await call("GET", "/v1/apps/todo/items", { query: { accountId: "a1" } });
  check("lists an empty account", empty.status === 200 && Array.isArray(empty.json?.items) && empty.json.items.length === 0, empty.text);
  const noAccount = await call("GET", "/v1/apps/todo/items");
  check(
    "listing without accountId is a JSON bad_request",
    noAccount.status === 400 && errorOf(noAccount).code === "bad_request" && errorOf(noAccount).message === "accountId is required",
    noAccount.text,
  );

  // --- creation -----------------------------------------------------------------
  const created = await call("POST", "/v1/apps/todo/items", {
    body: { ...scope, text: "  buy milk  ", sourceMessageId: "m1", sourceSenderName: "Ann" },
  });
  const first = created.json?.item;
  check("creates an item with 201", created.status === 201 && created.json?.alreadyExists === false, created.text);
  check("trims the text", first?.text === "buy milk", first?.text);
  check(
    "returns a camelCase item",
    first &&
      typeof first.id === "string" &&
      first.serverId === "s1" &&
      first.accountId === "a1" &&
      first.threadId === "t1" &&
      first.completed === false &&
      first.sourceMessageId === "m1" &&
      first.sourceSenderName === "Ann" &&
      Number.isInteger(first.createdAt) &&
      first.updatedAt === first.createdAt &&
      Object.keys(first).every((key) => !key.includes("_")),
    JSON.stringify(first),
  );

  const plain = await call("POST", "/v1/apps/todo/items", { body: { ...scope, text: "second" } });
  check("omits absent source fields", plain.status === 201 && !("sourceMessageId" in plain.json.item) && !("sourceSenderName" in plain.json.item), plain.text);

  const blankSource = await call("POST", "/v1/apps/todo/items", { body: { ...scope, text: "third", sourceMessageId: "   " } });
  check("treats a blank source id as absent", blankSource.status === 201 && !("sourceMessageId" in blankSource.json.item), blankSource.text);

  const duplicate = await call("POST", "/v1/apps/todo/items", { body: { ...scope, text: "again", sourceMessageId: "m1" } });
  check(
    "a repeated source message returns the existing item",
    duplicate.status === 200 && duplicate.json?.alreadyExists === true && duplicate.json?.item?.id === first.id,
    duplicate.text,
  );
  const otherThread = await call("POST", "/v1/apps/todo/items", {
    body: { ...scope, threadId: "t2", text: "elsewhere", sourceMessageId: "m1" },
  });
  check("the same source message in another thread is a new item", otherThread.status === 201 && otherThread.json?.item?.id !== first.id, otherThread.text);

  const blankText = await call("POST", "/v1/apps/todo/items", { body: { ...scope, text: "   " } });
  check(
    "blank text is rejected",
    blankText.status === 400 && errorOf(blankText).message === "text is required",
    blankText.text,
  );
  const longText = await call("POST", "/v1/apps/todo/items", { body: { ...scope, text: "a".repeat(2001) } });
  check(
    "text over 2000 characters is rejected",
    longText.status === 400 && errorOf(longText).message === "text exceeds 2000 characters",
    longText.text,
  );
  const limitText = await call("POST", "/v1/apps/todo/items", { body: { ...scope, text: "a".repeat(2000) } });
  check("exactly 2000 characters is accepted", limitText.status === 201, limitText.text);
  const emojiLimit = await call("POST", "/v1/apps/todo/items", { body: { ...scope, text: "😀".repeat(2000) } });
  check("the limit counts code points, not UTF-16 units", emojiLimit.status === 201, emojiLimit.text);
  const emojiOver = await call("POST", "/v1/apps/todo/items", { body: { ...scope, text: "😀".repeat(2001) } });
  check("2001 code points is rejected", emojiOver.status === 400, emojiOver.text);

  const noThread = await call("POST", "/v1/apps/todo/items", { body: { serverId: "s1", accountId: "a1", text: "x" } });
  check(
    "creation without threadId is rejected",
    noThread.status === 400 && errorOf(noThread).message === "threadId is required",
    noThread.text,
  );
  const arrayBody = await call("POST", "/v1/apps/todo/items", { body: [] });
  check(
    "a non-object body is rejected",
    arrayBody.status === 400 && errorOf(arrayBody).message === "request body must be a JSON object",
    arrayBody.text,
  );
  const malformed = await call("POST", "/v1/apps/todo/items", { raw: "{not json" });
  check(
    "malformed JSON is rejected",
    malformed.status === 400 && errorOf(malformed).message === "request body must be valid JSON",
    malformed.text,
  );
  const wrongType = await call("POST", "/v1/apps/todo/items", { body: { ...scope, text: 42 } });
  check("a non-string text is rejected", wrongType.status === 400 && errorOf(wrongType).message === "text must be a string", wrongType.text);

  // --- scopes and ordering ------------------------------------------------------
  const otherAccount = await call("POST", "/v1/apps/todo/items", { body: { ...scope, accountId: "a2", text: "other account" } });
  check("creates in another account", otherAccount.status === 201, otherAccount.text);

  const allAccount = await call("GET", "/v1/apps/todo/items", { query: { serverId: "s1", accountId: "a1" } });
  const texts = allAccount.json?.items?.map((item) => item.text) ?? [];
  check(
    "an account lists every thread",
    allAccount.status === 200 && allAccount.json.items.length === 6 && texts.includes("elsewhere"),
    allAccount.text,
  );
  check(
    "newest first, then by insertion",
    texts[0] === "😀".repeat(2000) && texts[1] === "a".repeat(2000) && texts[texts.length - 1] === "buy milk",
    JSON.stringify(texts.map((text) => text.slice(0, 12))),
  );
  const oneThread = await call("GET", "/v1/apps/todo/items", { query: { ...scope } });
  check(
    "a thread lists only its own items",
    oneThread.status === 200 && oneThread.json.items.every((item) => item.threadId === "t1") && oneThread.json.items.length === allAccount.json.items.length - 1,
    oneThread.text,
  );
  const otherAccountList = await call("GET", "/v1/apps/todo/items", { query: { serverId: "s1", accountId: "a2" } });
  check(
    "another account is isolated",
    otherAccountList.status === 200 && otherAccountList.json.items.length === 1 && otherAccountList.json.items[0].text === "other account",
    otherAccountList.text,
  );
  const otherServer = await call("GET", "/v1/apps/todo/items", { query: { serverId: "s2", accountId: "a1" } });
  check("another server is isolated", otherServer.status === 200 && otherServer.json.items.length === 0, otherServer.text);

  // --- updates ------------------------------------------------------------------
  const done = await call("PATCH", `/v1/apps/todo/items/${first.id}`, { body: { ...scope, completed: true } });
  check(
    "completes an item",
    done.status === 200 && done.json?.item?.completed === true && done.json?.item?.text === "buy milk" && done.json.item.updatedAt >= first.createdAt,
    done.text,
  );
  const renamed = await call("PATCH", `/v1/apps/todo/items/${first.id}`, { body: { ...scope, text: "  buy oat milk " } });
  check(
    "renames an item and keeps its state",
    renamed.status === 200 && renamed.json?.item?.text === "buy oat milk" && renamed.json?.item?.completed === true,
    renamed.text,
  );
  const reopened = await call("PATCH", `/v1/apps/todo/items/${first.id}`, { body: { ...scope, completed: false } });
  check("reopens an item", reopened.status === 200 && reopened.json?.item?.completed === false, reopened.text);
  const noFields = await call("PATCH", `/v1/apps/todo/items/${first.id}`, { body: { ...scope } });
  check(
    "an update without fields is rejected",
    noFields.status === 400 && errorOf(noFields).message === "completed or text is required",
    noFields.text,
  );
  const emptyPatch = await call("PATCH", `/v1/apps/todo/items/${first.id}`, { body: { ...scope, text: "  " } });
  check(
    "an empty text update is rejected",
    emptyPatch.status === 400 && errorOf(emptyPatch).message === "text cannot be empty",
    emptyPatch.text,
  );
  const wrongScope = await call("PATCH", `/v1/apps/todo/items/${first.id}`, { body: { ...scope, threadId: "t2", completed: true } });
  check(
    "an update from another thread is 404",
    wrongScope.status === 404 && errorOf(wrongScope).message === "todo not found",
    wrongScope.text,
  );
  const badCompleted = await call("PATCH", `/v1/apps/todo/items/${first.id}`, { body: { ...scope, completed: "yes" } });
  check("a non-boolean completed is rejected", badCompleted.status === 400 && errorOf(badCompleted).message === "completed must be a boolean", badCompleted.text);

  // --- deletion -----------------------------------------------------------------
  const wrongScopeDelete = await call("DELETE", `/v1/apps/todo/items/${first.id}`, { query: { ...scope, accountId: "a2" } });
  check("a delete from another account is 404", wrongScopeDelete.status === 404, wrongScopeDelete.text);
  const stillThere = await call("GET", "/v1/apps/todo/items", { query: { ...scope } });
  check("the item survived the refused delete", stillThere.json?.items?.some((item) => item.id === first.id) === true, stillThere.text);

  const toClear = await call("POST", "/v1/apps/todo/items", { body: { ...scope, text: "done one" } });
  const toClear2 = await call("POST", "/v1/apps/todo/items", { body: { ...scope, text: "done two" } });
  await call("PATCH", `/v1/apps/todo/items/${toClear.json.item.id}`, { body: { ...scope, completed: true } });
  await call("PATCH", `/v1/apps/todo/items/${toClear2.json.item.id}`, { body: { ...scope, completed: true } });
  const cleared = await call("DELETE", "/v1/apps/todo/items/completed", { query: { ...scope } });
  check("clears completed items", cleared.status === 200 && cleared.json?.deleted === 2, cleared.text);
  const afterClear = await call("GET", "/v1/apps/todo/items", { query: { ...scope } });
  check(
    "open items survive the clear",
    afterClear.json?.items?.length === stillThere.json.items.length && afterClear.json.items.every((item) => item.completed === false),
    afterClear.text,
  );
  const clearMethod = await call("GET", "/v1/apps/todo/items/completed", { query: { ...scope } });
  check("the completed route rejects other methods", clearMethod.status === 405, clearMethod.text);

  const removed = await call("DELETE", `/v1/apps/todo/items/${first.id}`, { query: { ...scope } });
  check("deletes an item with 204 and no body", removed.status === 204 && removed.text === "", `${removed.status} ${removed.text}`);
  const removedAgain = await call("DELETE", `/v1/apps/todo/items/${first.id}`, { query: { ...scope } });
  check("deleting it again is 404", removedAgain.status === 404 && errorOf(removedAgain).message === "todo not found", removedAgain.text);
  const deleteNoScope = await call("DELETE", `/v1/apps/todo/items/${first.id}`);
  check("a delete without a scope is rejected", deleteNoScope.status === 400 && errorOf(deleteNoScope).message === "accountId is required", deleteNoScope.text);

  // --- activations and persistence ----------------------------------------------
  const second = applyAppsService(fake.ctx, { dbPath });
  check("a second activation shares one route", fake.routes.size === 1);
  second();
  check("the route survives while an activation remains", fake.routes.has(`prefix:${APPS_PATH}`));

  const before = (await call("GET", "/v1/apps/todo/items", { query: { serverId: "s1", accountId: "a1" } })).json.items.length;
  dispose();
  dispose = undefined;
  check("the route is removed after the last activation", !fake.routes.has(`prefix:${APPS_PATH}`));
  check("the database file exists", existsSync(dbPath));

  const reopenedFake = fakeContext();
  dispose = applyAppsService(reopenedFake.ctx, { dbPath });
  const route2 = reopenedFake.routes.get(`prefix:${APPS_PATH}`);
  const table2 = [];
  for (const inject of reopenedFake.injections) inject(table2);
  const rotated = table2.find((entry) => entry.name === APPS_PROXY)?.value?.nonce;
  check("a reload publishes a fresh nonce", typeof rotated === "string" && rotated !== descriptor.nonce);
  origin = await listen((req, res) => {
    void route2.handler(req, res);
  });
  const staleNonce = await call("GET", "/v1/health", { nonce: descriptor.nonce });
  check("the previous nonce no longer opens the bridge", staleNonce.status === 403, `${staleNonce.status}`);
  activeNonce = rotated;
  const persisted = await call("GET", "/v1/apps/todo/items", { query: { serverId: "s1", accountId: "a1" } });
  check("items persist across a reopen", persisted.status === 200 && persisted.json.items.length === before, persisted.text);
  dispose();
  dispose = undefined;

  const db = new DatabaseSync(dbPath);
  const migrations = db.prepare("SELECT app_id, version FROM app_migrations").all();
  check(
    "each migration is recorded once",
    migrations.length === 5 &&
    migrations.filter((row) => row.app_id !== "report").every((row) => Number(row.version) === 1) &&
    migrations.filter((row) => row.app_id === "report").map((row) => Number(row.version)).sort().join() === "1,2,3" &&
    migrations.map((row) => row.app_id).sort().join() === "assistant,report,report,report,todo",
    JSON.stringify(migrations),
  );
  check("the database uses WAL", String(db.prepare("PRAGMA journal_mode").get()?.journal_mode) === "wal");
  db.close();
} finally {
  if (dispose) dispose();
  for (const server of servers) await new Promise((done) => server.close(done));
  cleanup();
  rmSync(dir, { recursive: true, force: true });
}

if (failures.length) {
  console.log(`\n${failures.length} check(s) failed`);
  process.exit(1);
}
console.log("\nall apps-service checks passed");
