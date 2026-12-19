#!/usr/bin/env node
/**
 * Builds the DSH client bundle for the agent-wechat client UI plugin.
 *
 * The client half is one self-contained ES module in the shape DSH's module
 * loader expects:
 *
 *   window.__ModuleLoader__.load({
 *     id, factory: require => { ...commonjs bundle...; return module.exports },
 *     meta: () => ({ stylesheets: { "<path>": { text: () => "<css>" } } }),
 *   });
 *
 * React and ReactDOM stay external: the Web GUI's module loader hands every
 * client bundle one shared React instance (see its `staticModules` table, which
 * exposes `react`, `react/jsx-runtime`, `react-dom` and `react-dom/client`).
 * Bundling a second React would render our components inside the host
 * reconciler while their hooks resolve against the bundled copy, which throws
 * "Invalid hook call" and makes the slot registry drop the entry.
 */
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { fileURLToPath } from "node:url";

import { adaptCssToPanel } from "./css-scope.mjs";

const PLUGIN_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
// The UI lives inside this standalone repository as a copy of packages/client-ui
// (the upstream reference implementation) under app/, so the plugin can bundle
// the app without requiring the monorepo checkout.
const PKG = JSON.parse(readFileSync(join(PLUGIN_ROOT, "package.json"), "utf8"));

/** Locate a usable esbuild installation from this package's node_modules. */
async function loadEsbuild() {
  try {
    const mod = await import("esbuild");
    return mod.default ?? mod;
  } catch {
    // pnpm keeps packages inside node_modules/.pnpm even when top-level hoisting is off.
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
    const entry = join(dirname(candidates[0].path), pkg.main ?? "lib/main.js");
    const mod = await import(pathToFileURL(entry).href);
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

const esbuild = await loadEsbuild();

const result = await esbuild.build({
  stdin: {
    contents: [
      'import "./embedded.ts";',
      'export * from "./index.ts";',
      'export * from "./wechat-app.tsx";',
    ].join("\n"),
    resolveDir: join(PLUGIN_ROOT, "src", "client"),
    sourcefile: "bundle-entry.ts",
    loader: "ts",
  },
  bundle: true,
  write: false,
  format: "cjs",
  platform: "browser",
  target: "es2022",
  jsx: "automatic",
  // Supplied by the Web GUI module loader; see the module doc above.
  external: ["react", "react/jsx-runtime", "react-dom", "react-dom/client"],
  nodePaths: [join(PLUGIN_ROOT, "node_modules")],
  define: {
    "import.meta.env.DEV": "false",
    "import.meta.env.PROD": "true",
    "import.meta.env.MODE": '"production"',
    // A CommonJS bundle has no `import.meta`. The apps client reads its
    // standalone endpoint from there; inside the panel the host bridge supplies
    // the endpoint instead, so an empty environment is the right stand-in.
    "import.meta.env": "{}",
    "process.env.NODE_ENV": '"production"',
  },
  outdir: join(PLUGIN_ROOT, "lib"),
  entryNames: "client-bundle",
  assetNames: "assets/[name]-[hash]",
  metafile: false,
  sourcemap: false,
  logLevel: "warning",
  loader: { ".json": "json" },
});

const jsFile = result.outputFiles.find((file) => file.path.endsWith(".js"));
if (!jsFile) throw new Error("esbuild produced no JavaScript output");
const css = result.outputFiles
  .filter((file) => file.path.endsWith(".css"))
  .map((file) => file.text)
  .join("\n");
const assets = result.outputFiles.filter(
  (file) => !file.path.endsWith(".js") && !file.path.endsWith(".css"),
);
if (assets.length) throw new Error(`unexpected bundled assets: ${assets.map((f) => f.path).join(", ")}`);

/**
 * The app CSS is written for the standalone page: it styles `body`/`:root` and
 * sizes the shell from the viewport (`100dvh`). Inside a DSH panel the app
 * shares the document with the host, so `scripts/css-scope.mjs` re-roots the
 * page-level selectors onto the plugin host element and turns each `100dvh`
 * into `var(--dsh-wechat-panel-height, 100dvh)`, which the panel host measures
 * and sets (`wechat-app.tsx`). Fixed overlays portaled to `document.body` stay
 * outside the measurement and fall back to the viewport height, as before.
 */
const stylesheets = {};
if (css.trim()) stylesheets["src/client/agent-wechat.css"] = adaptCssToPanel(css);
if (!Object.keys(stylesheets).length) throw new Error("esbuild produced no CSS output");

const id = PKG.name;
// `text` must be an actual function in the emitted module (JSON.stringify
// would drop functions), so emit the stylesheet map as source text.
const stylesheetEntries = Object.entries(stylesheets)
  .map(
    ([path, text]) =>
      `${JSON.stringify(path)}:{text:()=>${JSON.stringify(text)}}`,
  )
  .join(",");
const wrapper = `/* Generated by scripts/build.mjs; do not edit. */\n` +
  `window.__ModuleLoader__.load({id:${JSON.stringify(id)},factory:require=>{` +
  `var module={exports:{}};var exports=module.exports;\n` +
  jsFile.text +
  `\nreturn module.exports},meta:()=>({stylesheets:{${stylesheetEntries}}})});\n`;

const libDir = join(PLUGIN_ROOT, "lib");
mkdirSync(libDir, { recursive: true });
writeFileSync(join(libDir, "client.js"), wrapper, "utf8");

/**
 * The host half runs inside the DSH server process, not the browser. It is
 * built separately: Node platform, ES module output, `node:` builtins external,
 * and DSH packages external because the profile provides them at runtime.
 */
const hostResult = await esbuild.build({
  entryPoints: [join(PLUGIN_ROOT, "src", "index.ts")],
  bundle: true,
  write: false,
  format: "esm",
  platform: "node",
  target: "node22",
  external: ["node:*", "@deepseek-ai/*"],
  logLevel: "warning",
});
const hostFile = hostResult.outputFiles[0];
if (!hostFile?.text) throw new Error("esbuild produced no host JavaScript output");
const hostHeader = "/* Generated by scripts/build.mjs; do not edit. */\n";
writeFileSync(join(libDir, "index.js"), hostHeader + hostFile.text, "utf8");

const hash = createHash("sha256").update(wrapper + hostFile.text).digest("hex").slice(0, 12);
console.log(
  `built lib/client.js (${(wrapper.length / 1024).toFixed(0)} KiB) ` +
  `and lib/index.js (${(hostFile.text.length / 1024).toFixed(0)} KiB, sha256:${hash}, css:${css.length} chars)`,
);
