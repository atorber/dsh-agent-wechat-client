#!/usr/bin/env node
/**
 * Syncs the plugin's copy of the client UI with an upstream `agent-wechat`
 * checkout (`packages/client-ui`, plus `packages/shared` when present).
 *
 * `app/` holds a copy of the client UI's sources, locales and top-level
 * files, which `scripts/build.mjs` bundles (see ../README.md). Run this after
 * upstream changes to bring the copy level and re-apply the plugin's
 * customizations, instead of hand-copying files:
 *
 *   pnpm sync                                 # copy, then customize
 *   pnpm sync:check                           # list what differs; exit 1 if any
 *   node scripts/sync-app.mjs --upstream dir  # point at a specific checkout
 *
 * Upstream resolution order:
 *   1. `--upstream <dir>` (monorepo root or `packages/client-ui` dir)
 *   2. `AGENT_WECHAT_ROOT` environment variable
 *   3. `../agent-wechat` beside this repository
 *
 * A customization replaces an anchor that must occur exactly once in the
 * upstream file. When a change to `packages/client-ui` moves or rewords an
 * anchor, this command stops and names it: re-apply that customization at its
 * new home and update the anchor here.
 */
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, relative, resolve, sep } from "node:path";

const PLUGIN = resolve(import.meta.dirname, "..");

/** Top-level files of `packages/client-ui` that the copy mirrors. */
const FILES = [".gitignore", "CHANGELOG.md", "index.html", "package.json", "README.md", "tsconfig.json"];

/** Directories of `packages/client-ui` that the copy mirrors. */
const DIRECTORIES = ["locales", "src"];

/** The plugin's own files, kept inside the mirrored directories. */
const OWN_FILES = new Set(["src/hub-bridge.ts", "src/page-root.ts", "src/apps-bridge.ts"]);

/** What replaces the standalone auto-mount at the end of `src/main.tsx`. */
const STANDALONE_MOUNT = [
  "// Standalone browser entry. The DSH plugin imports Root and renders it into",
  "// its own panel; the flag keeps this auto-mount from double-rendering there.",
  "if (!(globalThis as { __AGENT_WECHAT_EMBEDDED__?: boolean }).__AGENT_WECHAT_EMBEDDED__) {",
  '  createRoot(document.getElementById("root")!).render(<Root />);',
  "}",
].join("\n");

/**
 * The plugin's changes to the copied files. Each `find` must occur exactly
 * once in the upstream file; a multi-line replacement takes the indentation of
 * its anchor's line.
 */
const CUSTOMIZATIONS = [
  {
    file: "src/main.tsx",
    edits: [
      // Glue to the plugin's own modules.
      {
        find: 'import { ConnectionForm, Login } from "./login.tsx";',
        replace: [
          'import { ConnectionForm, Login } from "./login.tsx";',
          'import { bridgedBootstrap } from "./hub-bridge.ts";',
          'import { pageRoot } from "./page-root.ts";',
        ].join("\n"),
      },
      // The theme class also goes on the page root, which declares the app's colour tokens.
      {
        find: 'document.body.classList.toggle("dark", dark);',
        replace: ['pageRoot().classList.toggle("dark", dark);', 'document.body.classList.toggle("dark", dark);'].join("\n"),
      },
      // Under DSH the Host publishes the desktop hub's session; open that before
      // the form. Spelled out in full so Biome's preferred wrapping is stable.
      {
        find: 'void (desktop ? desktopInvoke<DesktopSession | null>("desktop_bootstrap").then((session) => (session ? desktopConnect(session) : null)) : bootstrap())',
        replace: [
          "void (",
          '  desktop ? desktopInvoke<DesktopSession | null>("desktop_bootstrap").then((session) => (session ? desktopConnect(session) : null)) : bridgedBootstrap()',
          ")",
        ].join("\n"),
      },
      // Page-level state stays off the host's `document.body` (see page-root.ts).
      {
        find: 'document.body.classList.toggle("onboarding-active", !connection || changingHub);',
        replace: 'pageRoot().classList.toggle("onboarding-active", !connection || changingHub);',
      },
      {
        find: 'document.body.classList.toggle("onboarding-active", !showing);',
        replace: 'pageRoot().classList.toggle("onboarding-active", !showing);',
      },
      // The plugin renders Root into its own panel.
      { find: "function Root() {", replace: "export function Root() {" },
      { find: 'createRoot(document.getElementById("root")!).render(<Root />);', replace: STANDALONE_MOUNT },
    ],
  },
  {
    file: "src/login.tsx",
    edits: [
      { find: "bootstrap, connect, control, previewHubs, simulatorClock", replace: "bootstrap, control, previewHubs, simulatorClock" },
      {
        find: 'import { ErrorNotice, Icon, Welcome } from "./ui.tsx";',
        replace: ['import { ErrorNotice, Icon, Welcome } from "./ui.tsx";', 'import { bridgedConnect, suggestedHubEndpoint } from "./hub-bridge.ts";'].join(
          "\n",
        ),
      },
      // The form starts from the hub the panel is expected to reach.
      { find: "useState(initialEndpoint ?? location.origin)", replace: "useState(initialEndpoint ?? suggestedHubEndpoint())" },
      {
        find: "const connection = remembered ?? (await connect(endpoint, token));",
        replace: "const connection = remembered ?? (await bridgedConnect(endpoint, token));",
      },
    ],
  },
  {
    file: "src/apps/client.ts",
    edits: [
      // Glue to the plugin's own module.
      {
        find: 'import { desktop } from "../desktop.ts";',
        replace: ['import { desktop } from "../desktop.ts";', 'import { appsBridgeTarget } from "../apps-bridge.ts";'].join("\n"),
      },
      // Under DSH the apps service is a same-origin route on the GUI, not a
      // separate process on port 6180, so it needs no bearer token.
      {
        find: "const { baseUrl, token } = readBrowserConfig();",
        replace: [
          "const bridge = appsBridgeTarget();",
          "const { baseUrl, token } = bridge ? { baseUrl: bridge.baseUrl, token: undefined } : readBrowserConfig();",
        ].join("\n"),
      },
      // The bridge route is anonymous; the per-session nonce is what admits a call.
      {
        find: "if (token) headers.Authorization = `Bearer ${token}`;",
        replace: [
          "if (token) headers.Authorization = `Bearer ${token}`;",
          'if (bridge) headers["X-Agent-Wechat-Apps-Nonce"] = bridge.nonce;',
        ].join("\n"),
      },
    ],
  },
];

/** Relative paths of the regular files under `dir`, `/`-separated. */
function listFiles(dir, base = dir) {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return listFiles(path, base);
    return entry.isFile() ? [relative(base, path).split(sep).join("/")] : [];
  });
}

/** Apply the customizations of one file to its upstream text, LF-ended. */
function customize(file, text) {
  const edits = CUSTOMIZATIONS.filter((item) => item.file === file).flatMap((item) => item.edits);
  for (const { find, replace } of edits) {
    const occurrences = text.split(find).length - 1;
    if (occurrences !== 1) {
      throw Error(`${file}: the anchor occurs ${occurrences} times, expected once: ${JSON.stringify(find)}`);
    }
    const at = text.indexOf(find);
    const before = text.slice(text.lastIndexOf("\n", at) + 1, at);
    const indent = /^[ \t]*$/.test(before) ? before : "";
    text = text.replace(find, () => replace.replaceAll("\n", `\n${indent}`));
  }
  return text;
}

/** Text with CRLF line endings, as a Git checkout on Windows has them, read as LF. */
function lf(text) {
  return text.replaceAll("\r\n", "\n");
}

/** Remove `dir`'s empty subdirectories, then `dir` itself if it is empty too. */
function pruneEmpty(dir) {
  if (!existsSync(dir)) return;
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (entry.isDirectory()) pruneEmpty(join(dir, entry.name));
  }
  if (readdirSync(dir).length === 0) rmSync(dir, { recursive: true });
}

/** Top-level files of `packages/shared` mirrored into `vendor/agent-wechat-shared`. */
const SHARED_FILES = ["package.json", "tsconfig.json"];

/** Directories of `packages/shared` mirrored into `vendor/agent-wechat-shared`. */
const SHARED_DIRECTORIES = ["src"];

/** Resolve the upstream `client-ui` and optional `shared` directories from CLI/env/default. */
function resolveUpstream(argv) {
  let raw;
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg.startsWith("--upstream=")) {
      raw = arg.slice("--upstream=".length);
    } else if (arg === "--upstream") {
      const next = argv[i + 1];
      if (!next || next.startsWith("--")) throw new Error("--upstream requires a directory path");
      raw = next;
      i++;
    }
  }
  const base = resolve(raw || process.env.AGENT_WECHAT_ROOT || resolve(PLUGIN, "..", "agent-wechat"));
  const monorepoUi = join(base, "packages", "client-ui");
  if (existsSync(join(monorepoUi, "src")) && existsSync(join(monorepoUi, "locales"))) {
    const monorepoShared = join(base, "packages", "shared");
    const shared = existsSync(join(monorepoShared, "src")) ? monorepoShared : null;
    return { ui: monorepoUi, shared };
  }
  if (existsSync(join(base, "src")) && existsSync(join(base, "locales"))) {
    const siblingShared = resolve(base, "..", "shared");
    const shared = existsSync(join(siblingShared, "src")) ? siblingShared : null;
    return { ui: base, shared };
  }
  throw new Error(`Upstream client-ui not found at ${base}; pass --upstream <dir> or set AGENT_WECHAT_ROOT`);
}

/** Mirror files and directories from `sourceDir` into `targetDir` and report differences. */
function mirrorTree({ sourceDir, targetDir, files, directories, ownFiles = new Set(), transform, check }) {
  const mirrored = [...files, ...directories.flatMap((dir) => listFiles(join(sourceDir, dir)).map((rel) => `${dir}/${rel}`))];
  const changes = [];
  for (const rel of mirrored) {
    if (ownFiles.has(rel)) throw Error(`${sourceDir} now has ${rel}, which the plugin keeps as its own file`);
    const source = lf(readFileSync(join(sourceDir, rel), "utf8"));
    const content = transform ? transform(rel, source) : source;
    const target = join(targetDir, rel);
    if (existsSync(target) && lf(readFileSync(target, "utf8")) === content) continue;
    changes.push({ rel, state: check ? (existsSync(target) ? "changed" : "missing") : "copied" });
    if (check) continue;
    mkdirSync(dirname(target), { recursive: true });
    writeFileSync(target, content, "utf8");
  }
  const extra = directories
    .filter((dir) => existsSync(join(targetDir, dir)))
    .flatMap((dir) => listFiles(join(targetDir, dir)).map((rel) => `${dir}/${rel}`))
    .filter((rel) => !mirrored.includes(rel) && !ownFiles.has(rel));
  for (const rel of extra) {
    changes.push({ rel, state: "removed" });
    if (!check) rmSync(join(targetDir, rel));
  }
  if (!check && changes.length > 0) {
    for (const dir of directories) pruneEmpty(join(targetDir, dir));
  }
  return { mirroredCount: mirrored.length, changes };
}

/** Print sync status for one mirrored directory relative to the plugin root. */
function reportMirror({ targetDir, sourceDir, mirroredCount, ownFiles = new Set(), changes, check }) {
  const to = relative(PLUGIN, targetDir).split(sep).join("/");
  if (changes.length === 0) {
    const own = [...ownFiles].filter((rel) => existsSync(join(targetDir, rel)));
    const extra = own.length ? ` plus ${own.join(", ")}` : "";
    console.log(`${to} is in sync with ${sourceDir}: ${mirroredCount} copied files${extra}.`);
    return;
  }
  console.log(check ? `${to} differs from ${sourceDir}; run \`pnpm sync\`, then commit:` : `Brought ${to} level with ${sourceDir}:`);
  for (const { rel, state } of changes) {
    console.log(`  ${state.padEnd(8)} ${to}/${rel}`);
  }
}

function main() {
  const argv = process.argv.slice(2);
  const check = argv.includes("--check");
  const upstream = resolveUpstream(argv);

  const appDir = join(PLUGIN, "app");
  const appResult = mirrorTree({
    sourceDir: upstream.ui,
    targetDir: appDir,
    files: FILES,
    directories: DIRECTORIES,
    ownFiles: OWN_FILES,
    transform: (rel, source) => (CUSTOMIZATIONS.some((item) => item.file === rel) ? customize(rel, source) : source),
    check,
  });
  reportMirror({
    targetDir: appDir,
    sourceDir: upstream.ui,
    mirroredCount: appResult.mirroredCount,
    ownFiles: OWN_FILES,
    changes: appResult.changes,
    check,
  });

  let sharedChanges = 0;
  if (upstream.shared) {
    const sharedDir = join(PLUGIN, "vendor", "agent-wechat-shared");
    const sharedResult = mirrorTree({
      sourceDir: upstream.shared,
      targetDir: sharedDir,
      files: SHARED_FILES,
      directories: SHARED_DIRECTORIES,
      check,
    });
    sharedChanges = sharedResult.changes.length;
    reportMirror({
      targetDir: sharedDir,
      sourceDir: upstream.shared,
      mirroredCount: sharedResult.mirroredCount,
      changes: sharedResult.changes,
      check,
    });

    if (!check && (sharedChanges > 0 || !existsSync(join(sharedDir, "dist", "index.js")))) {
      const tscBin = join(PLUGIN, "node_modules", "typescript", "bin", "tsc");
      if (existsSync(tscBin)) {
        execFileSync(process.execPath, [tscBin, "-p", join(sharedDir, "tsconfig.json")], { stdio: "inherit" });
      } else {
        console.log("Run `pnpm install && pnpm build:shared` to compile vendor/agent-wechat-shared/dist.");
      }
    }
  }

  if (check && (appResult.changes.length > 0 || sharedChanges > 0)) {
    process.exitCode = 1;
  }
}

try {
  main();
} catch (error) {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
}
