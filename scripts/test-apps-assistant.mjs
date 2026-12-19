#!/usr/bin/env node
/**
 * Exercises the plugin's assistant app outside DSH.
 *
 * A fake `ctx.sessionController` stands in for DSH: it records prompts, feeds a
 * live event stream and exposes the approval / question listeners the app
 * registers on the session's Agent. The test drives the app over real HTTP,
 * against a temporary SQLite file, the way the panel does.
 *
 * Usage: node scripts/test-apps-assistant.mjs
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
  const dir = mkdtempSync(join(tmpdir(), "apps-assistant-mod-"));
  const file = join(dir, "apps-service.mjs");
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
    renames: [],
    listeners: new Map(),
    feeds: new Map(),
    scripts: [],
    nextSeq: 1,
  };
  const event = (type, data) => ({ type: "event", event: { type, seq: state.nextSeq++, time: Date.now(), data } });
  const controller = {
    async create(request) {
      state.created.push(request);
      return { sessionId: request.sessionId };
    },
    async rename(request) {
      state.renames.push(request);
      return { title: request.title, seq: 0 };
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
      const script = state.scripts.shift();
      if (script) void script(state.feeds.get(request.sessionId), request);
      return { accepted: true };
    },
    cancel(request) {
      state.cancels.push(request);
      const feed = state.feeds.get(request.sessionId);
      feed?.push(event("turn/end", { turn: 1, reason: { kind: "interrupted" } }));
      return { accepted: true };
    },
  };
  return { state, controller, event };
}

const { mod, cleanup } = await loadHostModule();
const dir = mkdtempSync(join(tmpdir(), "apps-assistant-"));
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

  const scope = { serverId: "hub1", accountId: "acct", threadId: "thread-a" };
  const base = "/v1/apps/assistant";

  // --- status ----------------------------------------------------------------
  const ready = await call("GET", `${base}/status`);
  check("status reports ready with a session service", ready.status === 200 && ready.json.availability === "ready", ready.text);
  withController = false;
  const missing = await call("GET", `${base}/status`);
  check("status reports dsh_missing without one", missing.json.availability === "dsh_missing", missing.text);
  const noService = await call("POST", `${base}/sessions`, { body: { ...scope } });
  check("creating a session without DSH is 503 unavailable", noService.status === 503 && noService.json.error.code === "unavailable", noService.text);
  withController = true;
  const settings = await call("PATCH", `${base}/settings`, { body: { model: "x" } });
  check("settings patch is accepted", settings.status === 200, settings.text);

  // --- sessions --------------------------------------------------------------
  const created = await call("POST", `${base}/sessions`, { body: { ...scope } });
  check("creating a session is 201", created.status === 201, created.text);
  const session = created.json.session;
  check("the DSH session is created in the assistant workspace", fake.state.created.length === 1 && fake.state.created[0].cwd.endsWith(join("agent-wechat", "assistant", "workspace")));
  check("the session starts idle with the default title", session.status === "idle" && session.title === "New conversation" && session.turnCount === 0);
  check("an untitled session leaves the DSH session name alone", fake.state.renames.length === 0);
  check("the DSH session id is minted by the plugin", session.dshSessionId.startsWith("aw-"));
  const listed = await call("GET", `${base}/sessions`, { query: { serverId: "hub1", accountId: "acct", threadId: "thread-a" } });
  check("the session is listed for its thread", listed.json.sessions.length === 1 && listed.json.sessions[0].id === session.id);
  const other = await call("GET", `${base}/sessions`, { query: { serverId: "hub1", accountId: "acct", threadId: "thread-b" } });
  check("another thread sees none", other.json.sessions.length === 0);
  const noAccount = await call("GET", `${base}/sessions`, { query: {} });
  check("listing needs an accountId", noAccount.status === 400, noAccount.text);

  // --- sending: a turn with a tool, an approval and a question ---------------
  const { event } = fake;
  fake.state.scripts.push(async (feed, request) => {
    await sleep(20);
    const approvalAnswer = fake.state.listeners
      .get(`${request.sessionId}:approval/request`)({ toolName: "bash", callId: "call-1", reason: "run ls" });
    await sleep(20);
    feed.push(event("tool/call", { callId: "call-1", name: "bash", arguments: { command: "ls" } }));
    const outcome = await approvalAnswer;
    await sleep(30);
    feed.push(event("tool/result", { message: { toolCallId: "call-1", content: [{ type: "text", text: `files (${outcome})` }] } }));
    await sleep(30);
    const answered = await fake.state.listeners.get(`${request.sessionId}:user-questions/request`)({
      questions: [{ id: "q1", question: "Which?", options: [{ label: "A" }, { label: "B" }] }],
    });
    feed.push(event("assistant/message", {
      turn: 1,
      step: 1,
      message: { role: "assistant", content: [{ type: "reasoning", text: "thinking" }, { type: "text", text: `done ${answered.answers[0].selected[0]}` }], source: { kind: "model", model: "m1" } },
    }));
    feed.push(event("turn/end", { turn: 1, reason: { kind: "completed" } }));
  });

  const sent = await call("POST", `${base}/sessions/${session.id}/messages`, {
    body: {
      ...scope,
      text: "  summarise this  ",
      quotedMessage: { messageId: "m9", senderName: "Ann", text: "quoted text" },
      chatContext: [
        { senderName: "Ann", isSelf: false, text: "hello", timestamp: "10:00" },
        { senderName: "Bob", isSelf: true, text: "hi" },
      ],
    },
  });
  check("sending is 202", sent.status === 202, sent.text);
  check("the session is running and titled after the first message", sent.json.session.status === "running" && sent.json.session.title === "summarise this" && sent.json.session.turnCount === 1);
  check("the first prompt also titles the DSH session", fake.state.renames.at(-1)?.sessionId === session.dshSessionId && fake.state.renames.at(-1)?.title === "summarise this");
  check("the user message event is first", sent.json.event.seq === 1 && sent.json.event.kind === "user_message" && sent.json.event.payload.contextCount === 2);
  const prompt = fake.state.prompts[0];
  check("the prompt goes to the DSH session as queued text", prompt.sessionId === session.dshSessionId && prompt.mode === "queue" && prompt.content[0].type === "text");
  check("the prompt carries the chat context", prompt.content[0].text.includes("<wechat_conversation>") && prompt.content[0].text.includes("[10:00] Ann: hello") && prompt.content[0].text.includes("Me (Bob): hi"));
  check("the prompt carries the quoted message", prompt.content[0].text.includes('<quoted_message sender="Ann">') && prompt.content[0].text.endsWith("summarise this"));
  const busy = await call("POST", `${base}/sessions/${session.id}/messages`, { body: { ...scope, text: "again" } });
  check("a second message while running is 409", busy.status === 409, busy.text);

  // The approval request reaches the panel through the long poll.
  let seen = [];
  let afterSeq = 1;
  let approval;
  for (let i = 0; i < 20 && !approval; i++) {
    const poll = await call("GET", `${base}/sessions/${session.id}/events`, { query: { ...scope, afterSeq, waitMs: 500 } });
    if (poll.status !== 200) {
      check("event poll succeeds", false, poll.text);
      break;
    }
    seen.push(...poll.json.events);
    afterSeq = poll.json.latestSeq;
    approval = poll.json.events.find((entry) => entry.kind === "approval_request");
  }
  check("the approval request is polled", approval?.payload.toolName === "bash" && approval.payload.reason === "run ls" && approval.payload.callId === "call-1", JSON.stringify(approval));
  const wrongScope = await call("POST", `${base}/sessions/${session.id}/approvals/${approval.payload.requestId}`, {
    body: { ...scope, threadId: "thread-b", outcome: "allowed-once" },
  });
  check("another thread cannot answer the approval", wrongScope.status === 404, wrongScope.text);
  const badOutcome = await call("POST", `${base}/sessions/${session.id}/approvals/${approval.payload.requestId}`, { body: { ...scope, outcome: "maybe" } });
  check("an invalid outcome is rejected", badOutcome.status === 400, badOutcome.text);
  const unknownApproval = await call("POST", `${base}/sessions/${session.id}/approvals/nope`, { body: { ...scope, outcome: "allowed-once" } });
  check("an unknown approval is 404", unknownApproval.status === 404, unknownApproval.text);
  const approve = await call("POST", `${base}/sessions/${session.id}/approvals/${approval.payload.requestId}`, { body: { ...scope, outcome: "allowed-once" } });
  check("approving is 204", approve.status === 204, approve.text);

  let question;
  for (let i = 0; i < 20 && !question; i++) {
    const poll = await call("GET", `${base}/sessions/${session.id}/events`, { query: { ...scope, afterSeq, waitMs: 500 } });
    seen.push(...poll.json.events);
    afterSeq = poll.json.latestSeq;
    question = poll.json.events.find((entry) => entry.kind === "question_request");
  }
  check("the question is polled", question?.payload.questions[0].id === "q1", JSON.stringify(question));
  const answer = await call("POST", `${base}/sessions/${session.id}/questions/${question.payload.requestId}`, {
    body: { ...scope, answers: [{ id: "q1", selected: ["B"] }] },
  });
  check("answering is 204", answer.status === 204, answer.text);

  let finished = false;
  for (let i = 0; i < 20 && !finished; i++) {
    const poll = await call("GET", `${base}/sessions/${session.id}/events`, { query: { ...scope, afterSeq, waitMs: 500 } });
    seen.push(...poll.json.events);
    afterSeq = poll.json.latestSeq;
    finished = poll.json.session.status === "idle" && poll.json.events.some((entry) => entry.kind === "status");
  }
  const kinds = seen.map((entry) => entry.kind);
  const order = ["approval_request", "approval_resolved", "tool_result", "question_request", "question_resolved", "assistant_message", "status"].map((kind) => kinds.indexOf(kind));
  check("the timeline is ordered", order.every((index, position) => index >= 0 && (position === 0 || index > order[position - 1])), kinds.join(","));
  const toolCall = seen.find((entry) => entry.kind === "tool_call");
  check("the tool call is projected", toolCall.payload.name === "bash" && toolCall.payload.argumentsPreview === '{"command":"ls"}');
  const toolResult = seen.find((entry) => entry.kind === "tool_result");
  check("the tool result carries the approval outcome", toolResult.payload.callId === "call-1" && toolResult.payload.preview === "files (allowed-once)");
  check("the approval is recorded as resolved", seen.some((entry) => entry.kind === "approval_resolved" && entry.payload.outcome === "allowed-once"));
  const reply = seen.find((entry) => entry.kind === "assistant_message");
  check("the assistant reply keeps text, reasoning and model", reply.payload.text === "done B" && reply.payload.reasoning === "thinking" && reply.payload.model === "m1");
  check("the turn settles to idle", finished);
  const seqs = seen.map((entry) => entry.seq);
  check("event sequence numbers are strictly increasing", seqs.every((seq, index) => index === 0 || seq > seqs[index - 1]));
  const after = await call("GET", `${base}/sessions/${session.id}/events`, { query: { ...scope, afterSeq: 0 } });
  check("replaying from zero returns the whole timeline", after.json.events.length === seen.length + 1 && after.json.events[0].kind === "user_message");

  // --- stop and cancellation --------------------------------------------------
  fake.state.scripts.push(async (feed, request) => {
    await sleep(10);
    void fake.state.listeners.get(`${request.sessionId}:approval/request`)({ toolName: "edit" }).then((outcome) => {
      fake.state.stopOutcome = outcome;
    });
  });
  const second = await call("POST", `${base}/sessions/${session.id}/messages`, { body: { ...scope, text: "second" } });
  check("a follow-up turn on the same session is accepted", second.status === 202, second.text);
  await sleep(100);
  const stopped = await call("POST", `${base}/sessions/${session.id}/stop`, { body: { ...scope } });
  check("stop cancels the DSH turn", stopped.status === 200 && fake.state.cancels.length === 1);
  await sleep(100);
  check("stop settles a pending approval as cancelled", fake.state.stopOutcome === "cancelled", String(fake.state.stopOutcome));
  const afterStop = await call("GET", `${base}/sessions/${session.id}/events`, { query: { ...scope, afterSeq } });
  check("stop leaves the session idle with a stopped status", afterStop.json.session.status === "idle" && afterStop.json.events.some((entry) => entry.kind === "status" && entry.payload.stopped === true), afterStop.text);

  // --- failures ---------------------------------------------------------------
  fake.state.scripts.push(async (feed) => {
    await sleep(10);
    feed.push(event("turn/end", { turn: 3, reason: { kind: "error", error: { message: "model offline", code: "llm" } } }));
  });
  await call("POST", `${base}/sessions/${session.id}/messages`, { body: { ...scope, text: "third" } });
  let failed;
  let failSeq = afterStop.json.latestSeq;
  for (let i = 0; i < 20 && !failed; i++) {
    const poll = await call("GET", `${base}/sessions/${session.id}/events`, { query: { ...scope, afterSeq: failSeq, waitMs: 500 } });
    failSeq = poll.json.latestSeq;
    failed = poll.json.events.find((entry) => entry.kind === "turn_error");
  }
  check("a failed turn is reported with its message", failed?.payload.message === "model offline" && failed.payload.code === "llm", JSON.stringify(failed));
  const afterFail = await call("GET", `${base}/sessions`, { query: { serverId: "hub1", accountId: "acct", threadId: "thread-a" } });
  check("the failure is kept on the session", afterFail.json.sessions[0].status === "idle" && afterFail.json.sessions[0].lastError === "model offline");

  // --- validation -------------------------------------------------------------
  const empty = await call("POST", `${base}/sessions/${session.id}/messages`, { body: { ...scope, text: "   " } });
  check("empty text is 400", empty.status === 400, empty.text);
  const long = await call("POST", `${base}/sessions/${session.id}/messages`, { body: { ...scope, text: "x".repeat(16001) } });
  check("over-long text is 400", long.status === 400, long.text);
  const tooMuchContext = await call("POST", `${base}/sessions/${session.id}/messages`, {
    body: { ...scope, text: "ok", chatContext: Array.from({ length: 81 }, () => ({ senderName: "a", isSelf: false, text: "t" })) },
  });
  check("more than 80 context messages is 400", tooMuchContext.status === 400, tooMuchContext.text);
  const foreign = await call("POST", `${base}/sessions/${session.id}/messages`, { body: { ...scope, threadId: "thread-b", text: "x" } });
  check("another thread cannot send into the session", foreign.status === 404, foreign.text);
  const ghost = await call("GET", `${base}/sessions/ghost/events`, { query: scope });
  check("an unknown session is 404", ghost.status === 404, ghost.text);
  const noNonce = await call("GET", `${base}/status`, { nonce: null });
  check("the assistant routes still need the nonce", noNonce.status === 403, noNonce.text);

  // --- delete -----------------------------------------------------------------
  const foreignDelete = await call("DELETE", `${base}/sessions/${session.id}`, { query: { ...scope, threadId: "thread-b" } });
  check("another thread cannot delete the session", foreignDelete.status === 404, foreignDelete.text);
  const deleted = await call("DELETE", `${base}/sessions/${session.id}`, { query: scope });
  check("deleting is 204", deleted.status === 204, deleted.text);
  const gone = await call("GET", `${base}/sessions`, { query: { serverId: "hub1", accountId: "acct", threadId: "thread-a" } });
  check("the deleted session is gone", gone.json.sessions.length === 0);
  const again = await call("DELETE", `${base}/sessions/${session.id}`, { query: scope });
  check("deleting twice is 404", again.status === 404, again.text);

  // --- restart ----------------------------------------------------------------
  const second2 = await call("POST", `${base}/sessions`, { body: { ...scope, title: "Kept" } });
  check("a titled session keeps its title", second2.json.session.title === "Kept");
  check("a titled session also renames its DSH session", fake.state.renames.at(-1)?.title === "Kept" && fake.state.renames.at(-1)?.sessionId === second2.json.session.dshSessionId);
  fake.state.scripts.push(async () => {});
  await call("POST", `${base}/sessions/${second2.json.session.id}/messages`, { body: { ...scope, text: "hang" } });
  dispose();
  dispose = undefined;
  await new Promise((done) => server.close(done));
  servers.length = 0;

  const fake2 = fakeController();
  const routes2 = new Map();
  const ctx2 = {
    on: () => () => {},
    get: (name) => (name === "sessionController" ? fake2.controller : undefined),
    webServer: { register: (route) => (routes2.set(route.path, route), () => routes2.delete(route.path)) },
  };
  const injections2 = [];
  ctx2.on = (name, handler) => (name === "webserver/index-inject" && injections2.push(handler), () => {});
  dispose = applyAppsService(ctx2, { dbPath });
  const table2 = [];
  for (const inject of injections2) inject(table2);
  const nonce2 = table2.find((entry) => entry.name === APPS_PROXY).value.nonce;
  check("a reload publishes a fresh nonce", nonce2 !== descriptor.nonce);
  const server2 = createServer((req, res) => routes2.get(APPS_PATH).handler(req, res));
  servers.push(server2);
  await new Promise((done) => server2.listen(0, "127.0.0.1", done));
  const response = await fetch(`http://127.0.0.1:${server2.address().port}${APPS_PATH}${base}/sessions/${second2.json.session.id}/events?serverId=hub1&accountId=acct&threadId=thread-a`, {
    headers: { "x-agent-wechat-apps-nonce": nonce2 },
  });
  const restored = await response.json();
  check("a turn left running by the previous process is settled", restored.session.status === "idle" && restored.events.some((entry) => entry.kind === "status" && entry.payload.stopped === true), JSON.stringify(restored));
  check("the timeline survives a reload", restored.events[0].kind === "user_message" && restored.events[0].payload.text === "hang");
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
console.log("\nall apps-assistant checks passed");
