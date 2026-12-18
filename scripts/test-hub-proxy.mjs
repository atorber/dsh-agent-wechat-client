#!/usr/bin/env node
/**
 * Exercises the host half of the plugin outside DSH.
 *
 * A stand-in `ctx` records the routes `applyHubProxy` registers, then the test
 * drives them against a real agent-wechat hub on the loopback interface. This
 * is the only part of the bridge that cannot be checked in the browser: it runs
 * in the DSH server process, so it is verified here before the user restarts.
 *
 * Usage: node scripts/test-hub-proxy.mjs [hubOrigin]
 */
import { createHash } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { createServer } from "node:http";
import { Socket as NetSocket } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const PLUGIN_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const HUB = process.argv[2] ?? "http://127.0.0.1:6174";

/** Locate a usable esbuild installation from this package's node_modules. */
async function loadEsbuild() {
  try {
    const mod = await import("esbuild");
    return mod.default ?? mod;
  } catch {
    const store = join(PLUGIN_ROOT, "node_modules", ".pnpm");
    const { readdirSync, existsSync, readFileSync } = await import("node:fs");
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

/** Bundle the host module so the test imports the same code DSH will. */
async function loadHostModule() {
  const esbuild = await loadEsbuild();
  const out = await esbuild.build({
    entryPoints: [join(PLUGIN_ROOT, "src", "host", "hub-proxy.ts")],
    bundle: true,
    write: false,
    format: "esm",
    platform: "node",
    target: "node22",
  });
  const dir = mkdtempSync(join(tmpdir(), "hub-proxy-"));
  const file = join(dir, "hub-proxy.mjs");
  const { writeFileSync } = await import("node:fs");
  writeFileSync(file, out.outputFiles[0].text, "utf8");
  return { mod: await import(pathToFileURL(file).href), cleanup: () => rmSync(dir, { recursive: true, force: true }) };
}

function compareVersions(a, b) {
  const parse = (v) => v.split(".").map((n) => Number.parseInt(n, 10) || 0);
  const [aa, bb] = [parse(a), parse(b)];
  for (let i = 0; i < Math.max(aa.length, bb.length); i++) {
    if ((aa[i] ?? 0) !== (bb[i] ?? 0)) return (aa[i] ?? 0) - (bb[i] ?? 0);
  }
  return 0;
}

/** Minimal stand-in for the DSH host context. */
function fakeContext() {
  const injections = [];
  const routes = new Map();
  const upgrades = new Map();
  return {
    injections,
    routes,
    upgrades,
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
        registerUpgrade: (route) => {
          upgrades.set(route.path, route);
          return () => upgrades.delete(route.path);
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
try {
  const { applyHubProxy, HTTP_PATH, WS_PATH, HUB_PROXY } = mod;
  const fake = fakeContext();
  const dispose = applyHubProxy(fake.ctx);

  check("registers HTTP prefix route", fake.routes.has(`prefix:${HTTP_PATH}`));
  check("registers WebSocket route", fake.upgrades.has(WS_PATH));
  check("registers index injection", fake.injections.length === 1);

  const table = [];
  for (const handler of fake.injections) handler(table);
  const descriptor = table.find((row) => row.kind === "global" && row.name === HUB_PROXY)?.value;
  check("publishes descriptor", Boolean(descriptor?.http && descriptor?.ws && descriptor?.nonce));
  const expectedEndpoint = mod.desktopEndpoint();
  check("publishes the desktop endpoint for auto-connect", descriptor?.endpoint === expectedEndpoint, `${descriptor?.endpoint} vs ${expectedEndpoint}`);
  if (expectedEndpoint) {
    let valid = false;
    try {
      const url = new URL(descriptor.endpoint);
      valid = (url.protocol === "http:" || url.protocol === "https:") && !url.username && !url.password;
    } catch {}
    check("desktop endpoint is a usable hub address", valid, descriptor.endpoint);
  }

  const route = fake.routes.get(`prefix:${HTTP_PATH}`);
  check("HTTP route stays anonymous", route?.auth === "anonymous");

  // Serve the registered handler on a throwaway port so a real HTTP client can
  // drive it, exactly as the DSH web server would.
  const server = createServer((req, res) => route.handler(req, res));
  server.on("upgrade", (req, socket, head) => fake.upgrades.get(WS_PATH).handler(req, socket, head));
  await new Promise((done) => server.listen(0, "127.0.0.1", done));
  const bridge = `http://127.0.0.1:${server.address().port}${HTTP_PATH}`;
  const hub = new URL(HUB);

  const forward = (params) =>
    fetch(`${bridge}?${new URLSearchParams({ target: hub.origin, nonce: descriptor.nonce, ...params })}`, { redirect: "manual" });

  // A desktop-session placeholder must be replaced with the resolved token;
  // a manually supplied token must pass through unchanged.
  const { resolveHubToken, forwardHeaders } = mod;
  const probeCtx = { credentials: { resolve: async () => ({ value: "resolved-probe-token" }) } };
  const token = await resolveHubToken(probeCtx);
  check("resolves the desktop token from credentials", token === "resolved-probe-token", String(token));
  const placeholder = forwardHeaders({ authorization: "Bearer desktop-native-session" }, token);
  check("replaces the desktop placeholder with the real token", placeholder.authorization === "Bearer resolved-probe-token", placeholder.authorization);
  const manual = forwardHeaders({ authorization: "Bearer manual-token" }, token);
  check("keeps a manually entered token", manual.authorization === "Bearer manual-token", manual.authorization);
  const missing = forwardHeaders({ authorization: "Bearer desktop-native-session" }, undefined);
  check("drops the placeholder when no credential is available", missing.authorization === undefined, String(missing.authorization));

  const health = await forward({ path: "/v1/health" });
  const body = await health.text();
  check("forwards a hub request", health.status === 401, `status=${health.status}`);
  check("hub answer passes through", body.includes("unauthorized") || body.includes("Unauthorized") || body.length > 0, body.slice(0, 80));
  check("no CORS header needed on the bridge", health.headers.get("access-control-allow-origin") === null);

  const noNonce = await fetch(`${bridge}?${new URLSearchParams({ target: hub.origin, path: "/v1/health" })}`);
  check("rejects a request without the nonce", noNonce.status === 403, `status=${noNonce.status}`);

  const badTarget = await forward({ target: "http://example.com", path: "/v1/health" });
  check("rejects a non-loopback target", badTarget.status === 400, `status=${badTarget.status}`);

  const badPath = await forward({ path: "/admin" });
  check("rejects a non-/v1 path", badPath.status === 400, `status=${badPath.status}`);

  const traversal = await forward({ path: "/v1/../../etc/passwd" });
  check("rejects a traversing path", traversal.status === 400, `status=${traversal.status}`);

  // The WebSocket route is an exact path, so a bogus ticket should reach the hub
  // and come back as the hub's own rejection rather than a bridge error.
  const upgradeStatus = await new Promise((done) => {
    const socket = new NetSocket();
    socket.once("error", () => done("socket-error"));
    socket.connect(server.address().port, "127.0.0.1", () => {
      const key = createHash("sha1").update("probe").digest("base64");
      socket.write(
        `GET ${WS_PATH}?${new URLSearchParams({ target: hub.origin, nonce: descriptor.nonce, path: "/v1/accounts/probe/calls/socket" })} HTTP/1.1\r\n` +
        `Host: 127.0.0.1:${server.address().port}\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n` +
        `Sec-WebSocket-Key: ${key}\r\nSec-WebSocket-Version: 13\r\n\r\n`,
      );
    });
    socket.once("data", (chunk) => {
      socket.destroy();
      done(String(chunk).split("\r\n")[0]);
    });
    setTimeout(() => {
      socket.destroy();
      done("timeout");
    }, 4000).unref();
  });
  check("tunnel reaches the hub", /HTTP\/1\.1 \d{3}/.test(String(upgradeStatus)), String(upgradeStatus));

  // A second activation in the same process (a reload that adds the new fiber
  // before dropping the old one) must reuse the live routes instead of
  // colliding with them, and must stop serving once both are disposed.
  const { applyHubProxy: applyAgain } = mod;
  const before = fake.routes.size;
  const disposeAgain = applyAgain(fake.ctx);
  check("second activation reuses the routes", fake.routes.size === before && fake.upgrades.size === 1);
  dispose();
  check("routes stay while one activation is live", fake.routes.has(`prefix:${HTTP_PATH}`));
  disposeAgain();
  check("routes are removed with the last activation", fake.routes.size === 0 && fake.upgrades.size === 0);

  await new Promise((done) => server.close(done));
} finally {
  cleanup();
}

if (failures.length) {
  console.error(`hub-proxy: ${failures.length} check(s) failed`);
  process.exit(1);
}
console.log("hub-proxy ok");
