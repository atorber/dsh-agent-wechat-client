/**
 * Check the client half of the same-origin bridge.
 *
 * `app/src/hub-bridge.ts` rewrites hub URLs onto the two routes the Host half
 * registers. The rewriting is what decides whether a panel request reaches the
 * hub at all, so it is exercised here without a browser: the module is bundled
 * with esbuild, `location` and `fetch` are replaced with recorders, and both the
 * bridged and the standalone (no descriptor) shapes are asserted.
 */
import { mkdtemp, rm } from "node:fs/promises";
import { readdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const packageRoot = resolve(here, "..");

/** Load esbuild from this package's dependencies or pnpm store. */
async function loadEsbuild() {
  try {
    const mod = await import("esbuild");
    return mod.default ?? mod;
  } catch {
    const store = join(packageRoot, "node_modules", ".pnpm");
    try {
      const names = (await readdir(store)).filter((name) => /^esbuild@\d/.test(name));
      names.sort((a, b) => {
        const left = a.slice("esbuild@".length).split(".").map(Number);
        const right = b.slice("esbuild@".length).split(".").map(Number);
        for (let i = 0; i < Math.max(left.length, right.length); i += 1) {
          const diff = (right[i] ?? 0) - (left[i] ?? 0);
          if (diff !== 0) return diff;
        }
        return 0;
      });
      for (const name of names) {
        const entry = join(store, name, "node_modules", "esbuild", "lib", "main.js");
        try {
          const mod = await import(pathToFileURL(entry).href);
          return mod.default ?? mod;
        } catch {
          // Try the next build.
        }
      }
    } catch {
      // Missing node_modules/.pnpm falls through to the error below.
    }
    throw new Error("esbuild is not installed; run `pnpm install` first");
  }
}

/** Bundle the client bridge module and import it. */
async function loadBridge() {
  const esbuild = await loadEsbuild();
  const outdir = await mkdtemp(join(tmpdir(), "agent-wechat-bridge-"));
  const result = await esbuild.build({
    entryPoints: [join(packageRoot, "app", "src", "hub-bridge.ts")],
    outfile: join(outdir, "hub-bridge.mjs"),
    bundle: true,
    format: "esm",
    platform: "browser",
    target: "es2022",
    nodePaths: [join(packageRoot, "node_modules")],
    logLevel: "silent",
  });
  if (result.errors.length > 0) throw new Error(result.errors[0].text);
  const mod = await import(pathToFileURL(join(outdir, "hub-bridge.mjs")).href);
  return { mod, cleanup: () => rm(outdir, { recursive: true, force: true }) };
}

const HUB = "http://127.0.0.1:6174";
const GUI = "http://127.0.0.1:3080";
const DESCRIPTOR = { http: "/__agent-wechat-hub", ws: "/__agent-wechat-hub/ws", nonce: "abc123" };

const failures = [];
function check(name, ok, detail = "") {
  if (ok) console.log(`ok   ${name}`);
  else {
    console.log(`FAIL ${name}${detail ? ` — ${detail}` : ""}`);
    failures.push(name);
  }
}

/** Install a fake page location and descriptor for one scenario. */
function stageBridge(descriptor) {
  const calls = [];
  Object.defineProperty(globalThis, "location", {
    configurable: true,
    value: { origin: GUI, host: "127.0.0.1:3080", protocol: "http:" },
  });
  if (descriptor) globalThis.__AGENT_WECHAT_HUB_PROXY__ = descriptor;
  else delete globalThis.__AGENT_WECHAT_HUB_PROXY__;
  const transport = (input, init) => {
    const raw = input instanceof Request ? input.url : String(input);
    calls.push({ url: new URL(raw), method: init?.method ?? (input instanceof Request ? input.method : "GET") });
    return Promise.resolve(new Response("{}", { status: 200 }));
  };
  return { calls, transport };
}

/** Install an in-memory localStorage; omitted entries start empty. */
function stageStorage(initial) {
  const entries = new Map(Object.entries(initial ?? {}));
  Object.defineProperty(globalThis, "localStorage", {
    configurable: true,
    value: {
      getItem: (key) => (entries.has(key) ? entries.get(key) : null),
      setItem: (key, value) => void entries.set(key, String(value)),
      removeItem: (key) => void entries.delete(key),
    },
  });
  return entries;
}

const { mod, cleanup } = await loadBridge();
try {
  const {
    hubProxy,
    bridgedFetch,
    bridgedWebSocketFactory,
    suggestedHubEndpoint,
    desktopBridgeSession,
    bridgedBootstrap,
    savedHubConnection,
    saveHubConnection,
  } = mod;

  // 1. Standalone: no descriptor means nothing is rewritten.
  let stage = stageBridge(undefined);
  check("no descriptor without the global", hubProxy() === undefined);
  check("standalone endpoint is the page origin", suggestedHubEndpoint() === GUI, suggestedHubEndpoint());
  check("standalone transport is the input transport", bridgedFetch(HUB, stage.transport) === stage.transport);
  check("standalone socket factory is absent", bridgedWebSocketFactory(HUB) === undefined);
  check("no desktop session without the descriptor", desktopBridgeSession() === undefined);

  // 2. Bridged page.
  stage = stageBridge(DESCRIPTOR);
  check("descriptor is read", hubProxy()?.nonce === "abc123");
  check("bridged endpoint suggests the local daemon", suggestedHubEndpoint() === HUB, suggestedHubEndpoint());
  check("no desktop session when the Host publishes no endpoint", desktopBridgeSession() === undefined);

  // 2b. Host published the desktop app's endpoint: auto-connect uses it with a
  // placeholder token (the Host swaps in the real secret server-side).
  stageBridge({ ...DESCRIPTOR, endpoint: "http://127.0.0.1:6174" });
  const session = desktopBridgeSession();
  check("desktop session is read from the descriptor", session?.endpoint === HUB, JSON.stringify(session));
  check("desktop session uses a placeholder token", session?.token === "desktop-native-session", session?.token);
  check("desktop session overrides the suggested endpoint", suggestedHubEndpoint() === HUB);
  stageBridge(DESCRIPTOR);

  // 2c. A connection the user made on the form is remembered in this browser.
  stageStorage();
  check("no saved connection at first", savedHubConnection() === undefined);
  saveHubConnection(`${HUB}/`, "key-one");
  check(
    "the hub address and access key are saved",
    savedHubConnection()?.endpoint === HUB && savedHubConnection()?.token === "key-one",
    JSON.stringify(savedHubConnection()),
  );
  saveHubConnection("http://127.0.0.1:6175", "key-two");
  check(
    "a new connection replaces the old one",
    savedHubConnection()?.endpoint === "http://127.0.0.1:6175" && savedHubConnection()?.token === "key-two",
    JSON.stringify(savedHubConnection()),
  );
  saveHubConnection("ftp://127.0.0.1:6174", "key-three");
  check("a non-HTTP address is not saved", savedHubConnection()?.endpoint === "http://127.0.0.1:6175");
  saveHubConnection(HUB, "");
  check("an empty access key is not saved", savedHubConnection()?.token === "key-two");
  stageStorage({ "agentwechat-hub-connection": "{not json" });
  check("a damaged saved connection is ignored", savedHubConnection() === undefined);
  stageStorage({ "agentwechat-hub-connection": JSON.stringify({ endpoint: "not a url", token: "x" }) });
  check("a saved connection without a usable address is ignored", savedHubConnection() === undefined);

  // 2d. Later visits open the saved connection without asking for the key again.
  stageStorage({ "agentwechat-hub-connection": JSON.stringify({ endpoint: HUB, token: "key-one" }) });
  const bootstrapCalls = [];
  const remembered = await bridgedBootstrap(async (endpoint, token) => {
    bootstrapCalls.push({ endpoint, token });
    return { endpoint };
  });
  check(
    "start-up opens the saved connection",
    bootstrapCalls.length === 1 && bootstrapCalls[0].endpoint === HUB && bootstrapCalls[0].token === "key-one",
    JSON.stringify(bootstrapCalls),
  );
  check("start-up returns the opened connection", remembered?.endpoint === HUB, JSON.stringify(remembered));
  stageStorage();

  const transport = bridgedFetch(HUB, stage.transport);

  await transport(`${HUB}/v1/accounts/self/messages?limit=5`, { headers: { authorization: "Bearer t" } });
  const read = stage.calls.at(-1);
  check("hub read goes to the bridge route", read.url.origin === GUI && read.url.pathname === DESCRIPTOR.http, read.url.href);
  check("target carries the hub origin", read.url.searchParams.get("target") === HUB);
  check("path carries the hub path and query", read.url.searchParams.get("path") === "/v1/accounts/self/messages?limit=5");
  check("nonce is attached", read.url.searchParams.get("nonce") === "abc123");

  await transport(`${HUB}/v1/accounts/self/messages`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ text: "hi" }),
  });
  const write = stage.calls.at(-1);
  check("hub write goes to the bridge route", write.url.origin === GUI && write.url.pathname === DESCRIPTOR.http, write.url.href);
  check("write method survives", write.method === "POST", write.method);

  await transport(`${HUB}/v1/accounts/self/messages`, {
    method: "POST",
    body: new Uint8Array([1, 2, 3]),
    duplex: "half",
  });
  check("binary write goes to the bridge route", stage.calls.at(-1).url.pathname === DESCRIPTOR.http);

  await transport(`${HUB}/v1/accounts/self/messages`, {
    method: "POST",
    body: new FormData(),
  });
  check("multipart write goes to the bridge route", stage.calls.at(-1).url.pathname === DESCRIPTOR.http);

  await transport("http://cdn.example.com/avatar.png");
  const outside = stage.calls.at(-1);
  check("unrelated origins pass through", outside.url.origin === "http://cdn.example.com", outside.url.href);

  await transport(`${HUB}/health`);
  const nonV1 = stage.calls.at(-1);
  check("non-/v1 hub paths pass through", nonV1.url.origin === HUB, nonV1.url.href);

  // 3. Call sockets.
  const opened = [];
  const factory = bridgedWebSocketFactory(HUB, (url) => {
    opened.push(url);
    return { readyState: 0 };
  });
  check("socket factory exists in a bridged page", typeof factory === "function");
  factory(`${HUB.replace("http:", "ws:")}/v1/accounts/self/calls/socket?ticket=one`, { headers: {}, maxPayload: 1 });
  const socket = new URL(opened.at(-1));
  check("socket uses the GUI origin", socket.protocol === "ws:" && socket.host === "127.0.0.1:3080", socket.href);
  check("socket uses the exact upgrade path", socket.pathname === DESCRIPTOR.ws, socket.pathname);
  check("socket carries the hub socket path and ticket", socket.searchParams.get("path") === "/v1/accounts/self/calls/socket?ticket=one");
  check("socket carries the nonce", socket.searchParams.get("nonce") === "abc123");

  let rejected = false;
  try {
    factory(`${HUB.replace("http:", "ws:")}/media/stream`, { headers: {}, maxPayload: 1 });
  } catch {
    rejected = true;
  }
  check("unexpected socket paths are rejected", rejected);
} finally {
  await cleanup();
}

if (failures.length) {
  console.error(`hub-bridge: ${failures.length} check(s) failed`);
  process.exit(1);
}
console.log("hub-bridge ok");
