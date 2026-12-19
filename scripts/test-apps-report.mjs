#!/usr/bin/env node
/**
 * Exercises the plugin's daily report app outside DSH.
 *
 * A fake `ctx.sessionController` stands in for DSH: it records the prompt,
 * emits a model reply and ends the turn. The test drives the app over real
 * HTTP against a temporary SQLite file, then bundles the panel's digest
 * collector with esbuild and checks it keeps private-chat messages only.
 *
 * Usage: node scripts/test-apps-report.mjs
 */
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const PLUGIN_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");

async function loadEsbuild() {
  try {
    const mod = await import("esbuild");
    return mod.default ?? mod;
  } catch {
    const store = join(PLUGIN_ROOT, "node_modules", ".pnpm");
    if (!existsSync(store)) throw new Error("esbuild not found; run `pnpm install` first");
    const found = readdirSync(store)
      .filter((name) => /^esbuild@\d/.test(name))
      .map((name) => join(store, name, "node_modules", "esbuild", "package.json"))
      .filter((path) => existsSync(path))
      .sort()
      .reverse();
    if (!found.length) throw new Error("esbuild not found; run `pnpm install` first");
    const pkg = JSON.parse(readFileSync(found[0], "utf8"));
    const mod = await import(pathToFileURL(join(dirname(found[0]), pkg.main ?? "lib/main.js")).href);
    return mod.default ?? mod;
  }
}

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
  const dir = mkdtempSync(join(tmpdir(), "apps-report-mod-"));
  const file = join(dir, "apps-service.mjs");
  writeFileSync(file, out.outputFiles[0].text, "utf8");
  return { mod: await import(pathToFileURL(file).href), cleanup: () => rmSync(dir, { recursive: true, force: true }) };
}

async function loadDigestModule() {
  const esbuild = await loadEsbuild();
  const out = await esbuild.build({
    entryPoints: [join(PLUGIN_ROOT, "app", "src", "apps", "report", "report-source.ts")],
    bundle: true,
    write: false,
    format: "esm",
    platform: "node",
    target: "node22",
  });
  const dir = mkdtempSync(join(tmpdir(), "apps-report-digest-"));
  const file = join(dir, "report-source.mjs");
  writeFileSync(file, out.outputFiles[0].text, "utf8");
  return { mod: await import(pathToFileURL(file).href), cleanup: () => rmSync(dir, { recursive: true, force: true }) };
}

async function loadSectionsModule() {
  const esbuild = await loadEsbuild();
  const out = await esbuild.build({
    entryPoints: [join(PLUGIN_ROOT, "app", "src", "apps", "report", "report-sections.ts")],
    bundle: true,
    write: false,
    format: "esm",
    platform: "node",
    target: "node22",
  });
  const dir = mkdtempSync(join(tmpdir(), "apps-report-sections-"));
  const file = join(dir, "report-sections.mjs");
  writeFileSync(file, out.outputFiles[0].text, "utf8");
  return { mod: await import(pathToFileURL(file).href), cleanup: () => rmSync(dir, { recursive: true, force: true }) };
}

async function loadStoreModule() {
  const esbuild = await loadEsbuild();
  const out = await esbuild.build({
    entryPoints: [join(PLUGIN_ROOT, "app", "src", "apps", "report", "report-store.ts")],
    bundle: true,
    write: false,
    format: "esm",
    platform: "node",
    target: "node22",
  });
  const dir = mkdtempSync(join(tmpdir(), "apps-report-store-"));
  const file = join(dir, "report-store.mjs");
  writeFileSync(file, out.outputFiles[0].text, "utf8");
  return { mod: await import(pathToFileURL(file).href), cleanup: () => rmSync(dir, { recursive: true, force: true }) };
}

const failures = [];
function check(name, ok, detail = "") {
  if (ok) console.log(`ok   ${name}`);
  else {
    console.log(`FAIL ${name}${detail ? ` — ${detail}` : ""}`);
    failures.push(name);
  }
}

const sleep = (ms) => new Promise((done) => setTimeout(done, ms));

async function waitFor(predicate, timeoutMs = 3000) {
  const started = Date.now();
  while (!predicate()) {
    if (Date.now() - started > timeoutMs) return false;
    await sleep(10);
  }
  return true;
}

/** A pushable async iterable, the shape of `observeEvent`. */
function eventFeed(signal) {
  const queue = [];
  let wake;
  const push = (frame) => {
    queue.push(frame);
    wake?.();
  };
  signal.addEventListener("abort", () => wake?.(), { once: true });
  const iterable = {
    async *[Symbol.asyncIterator]() {
      push({ type: "ready" });
      while (!signal.aborted) {
        if (queue.length === 0) await new Promise((done) => (wake = done));
        while (queue.length) yield queue.shift();
      }
    },
  };
  return { iterable, push };
}

/** A stand-in for DSH's session service plus the Agent listeners it hosts. */
function fakeController() {
  const state = {
    created: [],
    prompts: [],
    cancels: [],
    listeners: new Map(),
    feeds: new Map(),
    replies: [],
    nextSeq: 1,
    release: null,
  };
  const event = (type, data) => ({ type: "event", event: { type, seq: state.nextSeq++, time: Date.now(), data } });
  const controller = {
    async create(request) {
      state.created.push(request);
      return { sessionId: request.sessionId };
    },
    async resolveAgent(sessionId) {
      return {
        agent: {
          ctx: {
            on(name, listener) {
              state.listeners.set(`${sessionId}:${name}`, listener);
              return () => state.listeners.delete(`${sessionId}:${name}`);
            },
          },
        },
      };
    },
    observeEvent({ address }, signal) {
      const feed = eventFeed(signal);
      state.feeds.set(address.sessionId, feed);
      return feed.iterable;
    },
    async prompt(request) {
      state.prompts.push(request);
      const feed = state.feeds.get(request.sessionId);
      const reply = state.replies.shift() ?? {
        text: "## 今日总结\n\n今天的总结。\n\n## 关键内容\n\n- 要点一\n- 要点二",
      };
      const emit = () => {
        if (reply.kind === "error") {
          feed.push(event("turn/end", { turn: 1, reason: { kind: "error", error: { message: reply.error ?? "boom" } } }));
          return;
        }
        feed.push(
          event("assistant/message", {
            turn: 1,
            step: 1,
            message: { role: "assistant", content: [{ type: "text", text: reply.text }] },
          }),
        );
        feed.push(event("turn/end", { turn: 1, reason: { kind: "completed" } }));
      };
      if (reply.kind === "hold") state.release = emit;
      else setTimeout(emit, 0);
      return { accepted: true };
    },
    cancel(request) {
      state.cancels.push(request);
      return { accepted: true };
    },
  };
  return { state, controller, event };
}

const { mod, cleanup } = await loadHostModule();
const dir = mkdtempSync(join(tmpdir(), "apps-report-"));
const servers = [];
let dispose;
try {
  const { applyAppsService, APPS_PATH, APPS_PROXY } = mod;
  const dbPath = join(dir, "apps.db");
  process.env.DSH_HOME = join(dir, "home");

  const fake = fakeController();
  const injections = [];
  const routes = new Map();
  let withController = true;
  const ctx = {
    on: (name, handler) => {
      if (name === "webserver/index-inject") injections.push(handler);
      return () => {};
    },
    get: (name) => (name === "sessionController" && withController ? fake.controller : undefined),
    webServer: {
      register: (route) => {
        routes.set(`${route.kind}:${route.path}`, route);
        return () => routes.delete(`${route.kind}:${route.path}`);
      },
    },
  };
  dispose = applyAppsService(ctx, { dbPath });
  const table = [];
  for (const inject of injections) inject(table);
  const descriptor = table.find((entry) => entry.name === APPS_PROXY).value;
  const route = routes.get(`prefix:${APPS_PATH}`);
  const server = createServer((req, res) => route.handler(req, res));
  servers.push(server);
  await new Promise((done) => server.listen(0, "127.0.0.1", done));
  const origin = `http://127.0.0.1:${server.address().port}`;

  async function call(method, path, { query, body, nonce = descriptor.nonce } = {}) {
    const url = new URL(`${origin}${APPS_PATH}${path}`);
    for (const [key, value] of Object.entries(query ?? {})) url.searchParams.set(key, String(value));
    const response = await fetch(url, {
      method,
      headers: {
        ...(nonce ? { "x-agent-wechat-apps-nonce": nonce } : {}),
        ...(body === undefined ? {} : { "content-type": "application/json" }),
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    const text = await response.text();
    let json;
    try {
      json = text ? JSON.parse(text) : undefined;
    } catch {
      json = undefined;
    }
    return { status: response.status, json, text };
  }

  const base = "/v1/apps/report";
  const list = await call("GET", `${base}/reports`, { query: { serverId: "hub1", accountId: "acct" } });
  check("no reports yet", list.status === 200 && Array.isArray(list.json.reports) && list.json.reports.length === 0, list.text);

  const status = await call("GET", `${base}/status`);
  check("status reports the DSH runtime ready", status.status === 200 && status.json.availability === "ready", status.text);

  const missing = await call("GET", `${base}/reports`, { query: { serverId: "hub1" } });
  check("a report query needs an account", missing.status === 400, missing.text);

  const badDay = await call("GET", `${base}/reports/2026-02-30`, { query: { serverId: "hub1", accountId: "acct" } });
  check("an impossible day is rejected", badDay.status === 400, badDay.text);

  const chats = [
    {
      name: "张三",
      messages: [
        { senderName: "", isSelf: true, text: "早上好", at: Date.parse("2026-12-20T09:05:00+08:00") },
        { senderName: "张三", isSelf: false, text: "明天见", at: Date.parse("2026-12-20T10:30:00+08:00") },
      ],
    },
  ];
  const first = await call("POST", `${base}/reports/2026-12-20/generate`, {
    body: { serverId: "hub1", accountId: "acct", timezone: "Asia/Shanghai", chats },
  });
  check("a report is generated", first.status === 200 && first.json.report?.generation === 1, first.text);
  check(
    "the report keeps the model's Markdown",
    first.json?.report?.content?.includes("## 今日总结") && first.json?.report?.content?.includes("- 要点一"),
    first.text,
  );
  const prompt = fake.state.prompts[0]?.content?.[0]?.text ?? "";
  check("the prompt carries the chat log", prompt.includes("### 与 张三 的私聊") && prompt.includes("[09:05] 我: 早上好") && prompt.includes("[10:30] 张三: 明天见"), prompt.slice(0, 400));
  check("the prompt states the day", prompt.includes("2026-12-20"), "");
  check(
    "the prompt asks for the structured three sections",
    prompt.includes("## 一句话总结") && prompt.includes("## 重点内容") && prompt.includes("## 可能待办") &&
      prompt.includes("- [ ]") && prompt.includes("重点内容最多 5 条") && prompt.includes("这是所有聊天的总日报"),
    prompt.slice(0, 900),
  );
  check(
    "the report session is created in the report workspace",
    fake.state.created.length === 1 && String(fake.state.created[0].cwd).endsWith(join("agent-wechat", "report", "workspace")),
    JSON.stringify(fake.state.created),
  );
  check("the report session refuses approvals", fake.state.listeners.size >= 2, [...fake.state.listeners.keys()].join(","));
  const approvalKey = [...fake.state.listeners.keys()].find((key) => key.endsWith(":approval/request"));
  const refused = approvalKey ? await fake.state.listeners.get(approvalKey)({}) : undefined;
  check("an approval request from the report session is rejected", refused === "rejected", String(refused));

  const listed = await call("GET", `${base}/reports`, { query: { serverId: "hub1", accountId: "acct" } });
  check("the generated report is listed", listed.status === 200 && listed.json.reports.length === 1 && listed.json.reports[0].day === "2026-12-20", listed.text);

  const one = await call("GET", `${base}/reports/2026-12-20`, { query: { serverId: "hub1", accountId: "acct" } });
  check("a single day can be read", one.status === 200 && one.json.report?.generation === 1, one.text);

  const none = await call("GET", `${base}/reports/2026-12-19`, { query: { serverId: "hub1", accountId: "acct" } });
  check("a day without a report answers null", none.status === 200 && none.json.report === null, none.text);

  fake.state.replies.push({ text: "## 今日总结\n\n与张三的私聊总结。\n\n## 关键内容\n\n- 张三约了明天见面" });
  const threadGen = await call("POST", `${base}/reports/2026-12-20/generate`, {
    body: { serverId: "hub1", accountId: "acct", threadId: "zs", threadName: "张三", chats },
  });
  check("a report for one chat is generated", threadGen.status === 200 && threadGen.json.report?.generation === 1, threadGen.text);
  check(
    "the report remembers which chat it belongs to",
    threadGen.json?.report?.threadId === "zs" &&
      threadGen.json?.report?.threadName === "张三" &&
      threadGen.json?.report?.kind === "direct",
    threadGen.text,
  );
  const threadPrompt = fake.state.prompts.at(-1)?.content?.[0]?.text ?? "";
  check("a chat report prompt names that chat", threadPrompt.includes("与「张三」这个微信私聊会话"), threadPrompt.slice(0, 300));
  check("a chat report prompt asks for at most 8 key points", threadPrompt.includes("重点内容最多 8 条"), threadPrompt.slice(0, 300));
  check("a chat report does not inherit the all-chats report", !threadPrompt.includes("<previous_report>"), threadPrompt.slice(0, 300));

  const groupChats = [
    {
      name: "家庭群",
      kind: "group",
      messages: [
        { senderName: "", isSelf: true, text: "周六聚餐", at: Date.parse("2026-12-20T11:00:00+08:00") },
        { senderName: "李四", isSelf: false, text: "我来订餐厅", at: Date.parse("2026-12-20T11:05:00+08:00") },
      ],
    },
  ];
  fake.state.replies.push({ text: "## 今日总结\n\n家庭群商量了周六聚餐。\n\n## 关键内容\n\n- 李四订餐厅" });
  const groupGen = await call("POST", `${base}/reports/2026-12-20/generate`, {
    body: { serverId: "hub1", accountId: "acct", threadId: "family@chatroom", threadName: "家庭群", kind: "group", chats: groupChats },
  });
  check("a group chat report is generated", groupGen.status === 200 && groupGen.json.report?.kind === "group" && groupGen.json.report.threadId === "family@chatroom", groupGen.text);
  const groupPrompt = fake.state.prompts.at(-1)?.content?.[0]?.text ?? "";
  check("a group report prompt names that group", groupPrompt.includes("微信群聊「家庭群」") && groupPrompt.includes("### 群聊「家庭群」"), groupPrompt.slice(0, 400));
  const inferredGroup = await call("GET", `${base}/reports/2026-12-20`, { query: { serverId: "hub1", accountId: "acct", threadId: "family@chatroom" } });
  check("a threadId without kind is inferred as a group from its id", inferredGroup.status === 200 && inferredGroup.json.report?.kind === "group", inferredGroup.text);
  const kindList = await call("GET", `${base}/reports`, { query: { serverId: "hub1", accountId: "acct", kind: "group" } });
  check("the list can be filtered by kind", kindList.status === 200 && kindList.json.reports.length === 1 && kindList.json.reports[0].threadId === "family@chatroom", kindList.text);
  const badKind = await call("GET", `${base}/reports`, { query: { serverId: "hub1", accountId: "acct", kind: "weird" } });
  check("an unknown kind is refused", badKind.status === 400, badKind.text);
  const kindNeedsThread = await call("POST", `${base}/reports/2026-12-20/generate`, { body: { serverId: "hub1", accountId: "acct", kind: "group", chats: groupChats } });
  check("a group report needs a threadId", kindNeedsThread.status === 400, kindNeedsThread.text);
  const allWithThread = await call("POST", `${base}/reports/2026-12-20/generate`, { body: { serverId: "hub1", accountId: "acct", threadId: "zs", kind: "all", chats } });
  check("an all-chats report cannot name a threadId", allWithThread.status === 400, allWithThread.text);

  const threadList = await call("GET", `${base}/reports`, { query: { serverId: "hub1", accountId: "acct", threadId: "zs" } });
  check(
    "filtering by thread returns only that chat's reports",
    threadList.status === 200 && threadList.json.reports.length === 1 && threadList.json.reports[0].threadId === "zs",
    threadList.text,
  );
  const allList = await call("GET", `${base}/reports`, { query: { serverId: "hub1", accountId: "acct" } });
  check("the unfiltered list contains every report", allList.status === 200 && allList.json.reports.length === 3, allList.text);
  const threadDay = await call("GET", `${base}/reports/2026-12-20`, {
    query: { serverId: "hub1", accountId: "acct", threadId: "zs" },
  });
  check(
    "a single day can be read for one chat",
    threadDay.status === 200 && threadDay.json.report?.threadId === "zs" && threadDay.json.report.content.includes("与张三的私聊总结"),
    threadDay.text,
  );
  const otherThread = await call("GET", `${base}/reports`, { query: { serverId: "hub1", accountId: "acct", threadId: "nobody" } });
  check("another chat has no reports", otherThread.status === 200 && otherThread.json.reports.length === 0, otherThread.text);

  fake.state.replies.push({ text: "## 今日总结\n\n更新后的总结。\n\n## 关键内容\n\n- 新的要点" });
  const second = await call("POST", `${base}/reports/2026-12-20/generate`, {
    body: { serverId: "hub1", accountId: "acct", chats },
  });
  check("generating again bumps the generation", second.status === 200 && second.json.report?.generation === 2, second.text);
  check("the new text replaces the old one", second.json?.report?.content?.includes("更新后的总结"), second.text);
  const secondPrompt = fake.state.prompts.at(-1)?.content?.[0]?.text ?? "";
  check(
    "the previous report is handed to the model",
    secondPrompt.includes("<previous_report>") && secondPrompt.includes("第 1 次生成") && secondPrompt.includes("今天的总结"),
    secondPrompt.slice(0, 500),
  );

  fake.state.replies.push({ text: "## 今日总结\n\n张三的新总结。\n\n## 关键内容\n\n- 改期到下周" });
  const threadSecond = await call("POST", `${base}/reports/2026-12-20/generate`, {
    body: { serverId: "hub1", accountId: "acct", threadId: "zs", threadName: "张三", chats },
  });
  check(
    "regenerating a chat report bumps only its own version",
    threadSecond.status === 200 && threadSecond.json.report?.generation === 2,
    threadSecond.text,
  );
  const threadSecondPrompt = fake.state.prompts.at(-1)?.content?.[0]?.text ?? "";
  check(
    "the chat's previous version is handed to the model",
    threadSecondPrompt.includes("<previous_report>") && threadSecondPrompt.includes("与张三的私聊总结"),
    threadSecondPrompt.slice(0, 500),
  );
  const accountAfter = await call("GET", `${base}/reports/2026-12-20`, { query: { serverId: "hub1", accountId: "acct" } });
  check("the all-chats report has kind all", accountAfter.status === 200 && accountAfter.json.report?.kind === "all", accountAfter.text);
  check(
    "the all-chats report keeps its own content and version",
    accountAfter.status === 200 && accountAfter.json.report?.generation === 2 && accountAfter.json.report.threadId === "" && accountAfter.json.report.content.includes("更新后的总结"),
    accountAfter.text,
  );

  const empty = await call("POST", `${base}/reports/2026-12-20/generate`, {
    body: { serverId: "hub1", accountId: "acct", chats: [{ name: "张三", messages: [{ senderName: "张三", text: "   ", at: 0 }] }] },
  });
  check("an empty digest is refused", empty.status === 400 && empty.json?.error?.message === "chats contain no messages", empty.text);

  const badBody = await call("POST", `${base}/reports/2026-12-20/generate`, {
    body: { serverId: "hub1", accountId: "acct", day: "2026-12-19", chats },
  });
  check("the body day must match the path", badBody.status === 400, badBody.text);

  fake.state.replies.push({ kind: "error", error: "model unavailable" });
  const failed = await call("POST", `${base}/reports/2026-12-21/generate`, {
    body: { serverId: "hub1", accountId: "acct", chats },
  });
  check("a failed turn surfaces as unavailable", failed.status === 503 && failed.json?.error?.message === "model unavailable", failed.text);
  check("a failed turn is cancelled", fake.state.cancels.length === 1, JSON.stringify(fake.state.cancels));

  const held = fake.state.prompts.length;
  fake.state.replies.push({ kind: "hold", text: "## 今日总结\n\n并发。" });
  const pending = call("POST", `${base}/reports/2026-12-22/generate`, {
    body: { serverId: "hub1", accountId: "acct", chats },
  });
  const started = await waitFor(() => fake.state.prompts.length > held);
  const conflict = await call("POST", `${base}/reports/2026-12-22/generate`, {
    body: { serverId: "hub1", accountId: "acct", chats },
  });
  check("a second generation of the same day is refused while one runs", started && conflict.status === 409, conflict.text);
  fake.state.release?.();
  const settled = await pending;
  check("the held generation completes afterwards", settled.status === 200 && settled.json.report?.generation === 1, settled.text);

  withController = false;
  const noDsh = await call("GET", `${base}/status`);
  check("status says when DSH is missing", noDsh.status === 200 && noDsh.json.availability === "dsh_missing", noDsh.text);
  const unavailable = await call("POST", `${base}/reports/2026-12-23/generate`, {
    body: { serverId: "hub1", accountId: "acct", chats },
  });
  check("generating without DSH is unavailable", unavailable.status === 503 && unavailable.json?.error?.message === "DSH session service is not available", unavailable.text);
  withController = true;

  // ---- The panel's digest collector -------------------------------------
  const { mod: digest, cleanup: cleanupDigest } = await loadDigestModule();
  try {
    const dayStart = Date.parse("2026-12-20T00:00:00+08:00");
    const dayEnd = dayStart + 24 * 60 * 60 * 1000;
    const iso = (ms) => new Date(ms).toISOString();
    const messageCalls = [];
    const fakeClient = {
      async threads() {
        return {
          items: [
            { id: "zs", accountId: "acct", peerId: "zs", kind: "direct", displayName: "张三", lastMessage: { createdAt: iso(dayStart + 3600_000) } },
            { id: "family@chatroom", accountId: "acct", peerId: "family", kind: "group", displayName: "家庭群", lastMessage: { createdAt: iso(dayStart + 3600_000) } },
            { id: "old", accountId: "acct", peerId: "old", kind: "direct", displayName: "老友", lastMessage: { createdAt: iso(dayStart - 86_400_000) } },
            { id: "nodate", accountId: "acct", peerId: "nodate", kind: "direct", displayName: "无日期", lastMessage: null },
            { id: "gone", deleted: true, version: "1" },
          ],
          nextCursor: null,
        };
      },
      async messages(accountId, threadId, options) {
        messageCalls.push({ threadId, options });
        if (threadId === "zs") {
          return {
            items: [
              { id: "z5", createdAt: iso(dayEnd + 1000), direction: "incoming", body: "明天的消息" },
              { id: "z4", createdAt: iso(dayStart + 7200_000), direction: "incoming", body: "明天见" },
              { id: "z3", createdAt: iso(dayStart + 3600_000), direction: "outgoing", body: "早上好" },
              { id: "z2", createdAt: iso(dayStart - 3600_000), direction: "incoming", body: "昨天的消息" },
              { id: "z1", createdAt: iso(dayStart + 1000), direction: "incoming", body: "已撤回", recall: { by: "self" } },
            ],
            nextCursor: null,
          };
        }
        if (threadId === "family@chatroom") {
          return {
            items: [
              { id: "g2", createdAt: iso(dayStart + 5400_000), direction: "incoming", body: "明天聚餐", senderId: "wxid_member" },
              { id: "g1", createdAt: iso(dayStart + 1800_000), direction: "outgoing", body: "好的" },
            ],
            nextCursor: null,
          };
        }
        if (threadId === "nodate") {
          return {
            items: [{ id: "n1", createdAt: iso(dayStart + 10_800_000), direction: "incoming", body: "你好" }],
            nextCursor: null,
          };
        }
        return { items: [], nextCursor: null };
      },
    };
    const resolveName = (id) => (id === "wxid_member" ? "李四" : undefined);
    const result = await digest.collectReportDigest(fakeClient, "acct", dayStart, dayEnd, { resolveName });
    const texts = result.messages.map((message) => message.text);
    check(
      "the digest keeps the day's private and group chat messages",
      texts.join("|") === "好的|早上好|明天聚餐|明天见|你好",
      JSON.stringify(texts),
    );
    check("threads with only old messages are not loaded", messageCalls.every((entry) => entry.threadId !== "old"));
    const own = result.messages.find((message) => message.text === "早上好");
    const other = result.messages.find((message) => message.text === "明天见");
    check("own messages are flagged and carry no sender", own?.isSelf === true && own?.senderName === "" && own?.chatName === "张三" && own?.chatKind === "direct", JSON.stringify(own));
    check("incoming private messages carry the chat name as sender", other?.isSelf === false && other?.senderName === "张三" && other?.chatKind === "direct", JSON.stringify(other));
    const groupMessage = result.messages.find((message) => message.text === "明天聚餐");
    check("group messages carry their group and resolved sender", groupMessage?.chatKind === "group" && groupMessage?.chatName === "家庭群" && groupMessage?.senderName === "李四", JSON.stringify(groupMessage));
    check("digest timestamps are epoch milliseconds and ascending", result.messages.every((message, index, all) => index === 0 || all[index - 1].at <= message.at));

    const grouped = digest.reportChats(result);
    check(
      "the digest is grouped by chat for the API",
      grouped.length === 3 &&
        grouped[0].name === "家庭群" &&
        grouped[0].kind === "group" &&
        grouped[0].messages.length === 2 &&
        grouped[1].name === "张三" &&
        grouped[1].kind === "direct" &&
        grouped[1].messages.length === 2 &&
        grouped[2].name === "无日期",
      JSON.stringify(grouped.map((chat) => [chat.name, chat.kind])),
    );

    const emptyDay = await digest.collectReportDigest(fakeClient, "acct", dayEnd + 86_400_000, dayEnd + 2 * 86_400_000);
    check("a day without matching messages yields an empty digest", emptyDay.messages.length === 0);

    const beforeThreadCall = messageCalls.length;
    const threadDigest = await digest.collectReportDigest(fakeClient, "acct", dayStart, dayEnd, { threadId: "zs" });
    check(
      "a chat-scoped digest only reads that chat",
      threadDigest.messages.map((message) => message.text).join("|") === "早上好|明天见" &&
        messageCalls.slice(beforeThreadCall).every((entry) => entry.threadId === "zs"),
      JSON.stringify(threadDigest.messages.map((message) => message.text)),
    );

    const beforeGroupCall = messageCalls.length;
    const groupDigest = await digest.collectReportDigest(fakeClient, "acct", dayStart, dayEnd, {
      threadId: "family@chatroom",
      resolveName,
    });
    check(
      "a group-scoped digest only reads that group",
      groupDigest.messages.map((message) => message.text).join("|") === "好的|明天聚餐" &&
        messageCalls.slice(beforeGroupCall).every((entry) => entry.threadId === "family@chatroom"),
      JSON.stringify(groupDigest.messages.map((message) => message.text)),
    );

    const beforeKindCall = messageCalls.length;
    const groupKindDigest = await digest.collectReportDigest(fakeClient, "acct", dayStart, dayEnd, {
      kind: "group",
      resolveName,
    });
    check(
      "a kind-scoped digest reads only that kind of chat",
      groupKindDigest.messages.map((message) => message.text).join("|") === "好的|明天聚餐" &&
        messageCalls.slice(beforeKindCall).every((entry) => entry.threadId === "family@chatroom"),
      JSON.stringify(groupKindDigest.messages.map((message) => message.text)),
    );

    const beforeDirectCall = messageCalls.length;
    const directKindDigest = await digest.collectReportDigest(fakeClient, "acct", dayStart, dayEnd, { kind: "direct" });
    check(
      "a direct-scoped digest skips group chats",
      directKindDigest.messages.map((message) => message.text).join("|") === "早上好|明天见|你好" &&
        messageCalls.slice(beforeDirectCall).every((entry) => entry.threadId !== "family@chatroom"),
      JSON.stringify(directKindDigest.messages.map((message) => message.text)),
    );
  } finally {
    cleanupDigest();
  }

  // ---- Report list preview ----------------------------------------------
  const store = await loadStoreModule();
  try {
    check(
      "a report preview is the first prose line, not its heading",
      store.mod.reportPreview("## 今日总结\n\n今天的总结。\n\n## 关键内容\n\n- 要点一") === "今天的总结。",
    );
    check(
      "a report preview strips list markers and inline markdown",
      store.mod.reportPreview("## 今日总结\n- 第一条**要点**\n- 第二条") === "第一条要点",
    );
    check("a report preview stays on one line", !store.mod.reportPreview("第一行\n第二行").includes("\n"));
    check("a report preview never invents text", store.mod.reportPreview("## 今日总结\n\n") === "");
  } finally {
    store.cleanup();
  }

  // ---- Structured report sections --------------------------------------
  const { mod: sections, cleanup: cleanupSections } = await loadSectionsModule();
  try {
    const structured = sections.parseReportSections(
      "## 一句话总结\n\n今天敲定了周五发布。\n\n## 重点内容\n\n- 已完成登录修复 — 张三\n- 发布时间定在周五 15:00\n\n## 可能待办\n\n- [ ] 张三 周五前补测试\n- [x] 李四 整理发布说明",
    );
    check(
      "a structured report parses its three sections",
      structured.summary === "今天敲定了周五发布。" &&
        structured.points.join("|") === "已完成登录修复 — 张三|发布时间定在周五 15:00" &&
        structured.todos.join("|") === "张三 周五前补测试|李四 整理发布说明",
      JSON.stringify(structured),
    );
    check(
      "a report without possible todos parses none",
      sections.parseReportSections("## 一句话总结\n\n没有事情。\n\n## 可能待办\n\n无\n").todos.length === 0,
    );
    const legacy = sections.parseReportSections("## 今日总结\n\n旧版总结。\n\n## 关键内容\n\n- 旧要点");
    check(
      "an older two-section report still maps to the new sections",
      legacy.summary === "旧版总结。" && legacy.points.join("|") === "旧要点" && legacy.todos.length === 0,
      JSON.stringify(legacy),
    );
    check(
      "a report without any known section is not structured",
      !sections.hasReportSections(sections.parseReportSections("只是一段没有标题的文字")),
    );
    check(
      "a report todo source id is stable per day and text",
      sections.reportTodoSourceId("2026-12-20", "补测试") === sections.reportTodoSourceId("2026-12-20", "补测试") &&
        sections.reportTodoSourceId("2026-12-20", "补测试") !== sections.reportTodoSourceId("2026-12-21", "补测试") &&
        sections.reportTodoSourceId("2026-12-20", "补测试") !== sections.reportTodoSourceId("2026-12-20", "写说明") &&
        sections.reportTodoSourceId("2026-12-20", "补测试").startsWith("report:2026-12-20:"),
    );
  } finally {
    cleanupSections();
  }
} finally {
  dispose?.();
  for (const server of servers) server.close();
  rmSync(dir, { recursive: true, force: true });
  cleanup();
}

if (failures.length) {
  console.error(`\n${failures.length} check(s) failed`);
  process.exit(1);
}
