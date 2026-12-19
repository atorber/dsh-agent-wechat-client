/**
 * Build-time CSS adaptation that keeps the app's page-global styles inside the
 * DSH panel.
 *
 * Standalone, the client UI *is* the page: it styles `body` and `:root`, sets a
 * page background and resets `box-sizing`. Inside the DSH Web GUI the app shares
 * the page with the host, so those rules would restyle the host document — in
 * particular `body { height: 100dvh; overflow: hidden }` fixes the host page to
 * one viewport and forbids scrolling, which breaks the host's own conversation
 * view.
 *
 * Two rewrites therefore run over the aggregated app CSS:
 *
 * 1. Every `100dvh` becomes `var(--dsh-wechat-panel-height, 100dvh)`. The panel
 *    entry measures its slot and sets that variable (`wechat-app.tsx`), so
 *    in-flow layout tracks the panel instead of the window. Fixed overlays
 *    portaled to `document.body` sit outside the measurement, fall back to
 *    `100dvh` and keep their viewport semantics.
 * 2. Page-level selectors are re-rooted onto the plugin host element:
 *    `html` / `body` / `:root` become `.dsh-wechat-app`, and a bare `*` becomes
 *    `.dsh-wechat-app, .dsh-wechat-app *`. The app is mounted inside that
 *    element, so it keeps its reset, tokens and background while the host
 *    document keeps its own.
 * 3. The light palette is declared on `:root` only, and the app portals its
 *    dialogs, menus and overlays to `document.body` — outside the host
 *    element. Those layers would resolve `var(--surface)` / `var(--line)` /
 *    `var(--ink)` against nothing (an invalid declaration), so the `:root`
 *    palette is also repeated on `body`. The dark palette `.dark` is already
 *    unscoped and reaches them through `body.dark`.
 *
 * The rewrite parses the stylesheet instead of pattern-matching raw text, so
 * comments, nested at-rules and declaration values that merely contain the word
 * `body` are left alone.
 */

/** Class of the element the app is mounted in. Mirrors `wechat-app.tsx`. */
export const HOST_CLASS = "dsh-wechat-app";

const HOST = `.${HOST_CLASS}`;

const PAGE_SELECTOR = /^(?:html|body|:root)(?![\w-])/;

/**
 * Re-root one complex selector. Only a leading page-level compound is replaced,
 * so `body .rail`, `body.dark` and `:root[data-palette="rose"] .card` keep their
 * tail and gain the host prefix.
 */
function rescope(selector) {
  const trimmed = selector.trim();
  if (!trimmed) return trimmed;
  if (trimmed === "*") return `${HOST}, ${HOST} *`;
  if (!PAGE_SELECTOR.test(trimmed)) return trimmed;
  const host = `${HOST}${trimmed.replace(PAGE_SELECTOR, "")}`;
  // Portaled layers hang off `body`; the token blocks must reach them too.
  return trimmed === ":root" ? `${host}, body` : host;
}

/**
 * Re-root a whole selector list, keeping its surrounding whitespace so the
 * rewritten stylesheet stays readable. Page-level parts collapse into the same
 * host selector, so duplicates that result from that (`html,body`) are dropped.
 */
function rescopeList(selectorList) {
  const lead = selectorList.slice(0, selectorList.length - selectorList.trimStart().length);
  const trail = selectorList.slice(selectorList.trimEnd().length);
  const seen = new Set();
  const parts = [];
  for (const part of selectorList.trim().split(",")) {
    for (const single of rescope(part).split(",")) {
      const key = single.trim();
      if (seen.has(key)) continue;
      seen.add(key);
      parts.push(single);
    }
  }
  return `${lead}${parts.join(",")}${trail}`;
}

/**
 * Split the whitespace and comments that precede a rule's selector list.
 *
 * Section banner comments (the `app/src/style.css` ones esbuild emits) arrive
 * inside the prelude: a comment starts after the previous rule's closing brace
 * and sits in the text collected up to the next `{`. If it stayed in, the
 * prelude would begin with a comment opener rather than `:root` / `body` /
 * `html`, so the page-level selector would go unrecognised and its rule would
 * keep styling the host document.
 */
function splitLeadingComments(prelude) {
  let i = 0;
  while (i < prelude.length) {
    const ch = prelude[i];
    if (ch === " " || ch === "\t" || ch === "\n" || ch === "\r") {
      i++;
      continue;
    }
    if (ch === "/" && prelude[i + 1] === "*") {
      const end = prelude.indexOf("*/", i + 2);
      i = end === -1 ? prelude.length : end + 2;
      continue;
    }
    break;
  }
  return [prelude.slice(0, i), prelude.slice(i)];
}

/** Index just past the end of a `{...}` block whose `{` is at `open`. */
function blockEnd(css, open) {
  let depth = 0;
  for (let i = open; i < css.length; i++) {
    const ch = css[i];
    if (ch === "{") depth++;
    else if (ch === "}") {
      depth--;
      if (depth === 0) return i + 1;
    }
  }
  throw new Error("unbalanced CSS block");
}

/** Index just past the closing quote of a string starting at `start`. */
function stringEnd(css, start) {
  const quote = css[start];
  for (let i = start + 1; i < css.length; i++) {
    if (css[i] === "\\") i++;
    else if (css[i] === quote) return i + 1;
  }
  throw new Error("unterminated CSS string");
}

/**
 * Walk a stylesheet, rescoping the prelude of every style rule and leaving
 * declaration blocks, at-rule preludes and comments untouched.
 */
function rewriteRules(css) {
  let out = "";
  let i = 0;
  while (i < css.length) {
    const ch = css[i];
    if (ch === "/" && css[i + 1] === "*") {
      const end = css.indexOf("*/", i + 2);
      const stop = end === -1 ? css.length : end + 2;
      out += css.slice(i, stop);
      i = stop;
      continue;
    }
    if (ch === '"' || ch === "'") {
      const end = stringEnd(css, i);
      out += css.slice(i, end);
      i = end;
      continue;
    }
    // Collect a prelude up to the next `{`, `;` or stray `}`.
    const start = i;
    let preludeEnd = -1;
    let terminator = "";
    while (i < css.length) {
      const c = css[i];
      if (c === "/" && css[i + 1] === "*") {
        const end = css.indexOf("*/", i + 2);
        i = end === -1 ? css.length : end + 2;
        continue;
      }
      if (c === '"' || c === "'") {
        i = stringEnd(css, i);
        continue;
      }
      if (c === "{" || c === ";" || c === "}") {
        preludeEnd = i;
        terminator = c;
        break;
      }
      i++;
    }
    if (preludeEnd === -1) {
      out += css.slice(start);
      break;
    }
    const prelude = css.slice(start, preludeEnd);
    if (terminator === "}") {
      // A stray closing brace (invalid CSS the bundler still passes through):
      // copy it and move on instead of re-reading the same index forever.
      out += `${prelude}}`;
      i = preludeEnd + 1;
      continue;
    }
    if (terminator === ";") {
      // At-rule without a block, e.g. `@import url("x.css");`.
      out += `${prelude};`;
      i = preludeEnd + 1;
      continue;
    }
    const end = blockEnd(css, preludeEnd);
    const body = css.slice(preludeEnd, end);
    const trimmed = prelude.trimStart();
    if (trimmed.startsWith("@")) {
      // Conditional group rules hold further rules; other at-rules hold declarations.
      const name = /^@([\w-]+)/.exec(trimmed)?.[1] ?? "";
      const nested =
        name === "media" || name === "supports" || name === "layer" ||
        name === "container" || name === "scope";
      if (nested) {
        const inner = body.slice(1, body.length - 1);
        out += `${prelude}{${rewriteRules(inner)}}`;
      } else {
        out += `${prelude}${body}`;
      }
    } else {
      const [comments, selectors] = splitLeadingComments(prelude);
      out += `${comments}${rescopeList(selectors)}{${body.slice(1)}`;
    }
    i = end;
  }
  return out;
}

/**
 * Rewrite the aggregated app CSS for panel scope: viewport-height fallbacks and
 * page-level selectors, as described in the module doc.
 */
export function adaptCssToPanel(css) {
  return rewriteRules(css).replaceAll("100dvh", "var(--dsh-wechat-panel-height, 100dvh)");
}
