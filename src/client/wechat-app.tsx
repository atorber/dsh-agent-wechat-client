/**
 * Mounts the agent-wechat client app into a DSH panel.
 *
 * The app instance is created once per page and outlives panel switches:
 * leaving the panel detaches the app's DOM node without unmounting its React
 * tree, so the hub connection, caches and open conversations survive
 * navigating between DSH panels, matching the standalone app where the page
 * (and with it the connection) stays open. The app closes its own connection
 * when the page unloads.
 *
 * Sizing: the app CSS sizes its shell from the standalone page's viewport
 * height. The build rewrites those `100dvh` declarations to
 * `var(--dsh-wechat-panel-height, 100dvh)`; here the panel area is measured and
 * published as that variable (and as an explicit height on the slot), so the
 * shell always fills the panel no matter how the host's slot renderer wraps
 * the entry.
 */
import { createElement, useEffect, useRef, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { Root as AppRoot } from "../../app/src/main.tsx";
import { applyChatFontSize, currentChatFontSize } from "../../app/src/chat-font-size.ts";

/**
 * Hosts the app's page-level state. The app is written for a page of its own and
 * puts document-wide state classes (`onboarding-active`) on `document.body`;
 * under DSH that would restyle the host document — `onboarding-active` makes
 * body a scrolling element and collapses the host's own layout, which stopped
 * the conversation panel from scrolling to the bottom. The app therefore looks
 * this element up (`app/src/page-root.ts`) and keeps that state here instead.
 * The app's theme class still goes on `document.body` so portaled overlays
 * inherit it.
 */
declare global {
  // eslint-disable-next-line no-var
  var __AGENT_WECHAT_PAGE_ROOT__: Element | undefined;
}

let host: HTMLDivElement | null = null;
let root: Root | null = null;

function ensureAppHost(): HTMLDivElement {
  if (host) return host;
  host = document.createElement("div");
  host.className = "dsh-wechat-app";
  globalThis.__AGENT_WECHAT_PAGE_ROOT__ = host;
  // The chat font size attribute is set once at module load, before this host
  // exists; apply the stored choice now that pageRoot() resolves to it.
  applyChatFontSize(currentChatFontSize());
  root = createRoot(host);
  root.render(createElement(AppRoot));
  return host;
}

/**
 * Nearest ancestor with a *definite* height: the panel area the entry sits in.
 * Slot renderers may insert wrappers whose height is auto (content-driven), and
 * sizing our box from such a wrapper would feed back into it and grow without
 * bound. A computed height other than `auto` comes from the host layout, so it
 * is safe to observe and to copy.
 */
function findPanelBox(element: HTMLElement): HTMLElement | null {
  for (
    let node: HTMLElement | null = element.parentElement;
    node && node !== document.body;
    node = node.parentElement
  ) {
    const { height } = window.getComputedStyle(node);
    if (height !== "auto" && node.getBoundingClientRect().height > 0) return node;
  }
  return null;
}

/**
 * Panel entry rendering the persistent agent-wechat app host. The app node is
 * re-attached on every mount and detached (kept alive) on unmount.
 */
export function WechatPanel(): ReactNode {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const container = ref.current;
    if (!container) return;
    const appHost = ensureAppHost();
    container.appendChild(appHost);

    const box = findPanelBox(container);
    const publishHeight = (height: number): void => {
      if (height <= 0) return;
      const px = `${height}px`;
      container.style.height = px;
      appHost.style.setProperty("--dsh-wechat-panel-height", px);
    };

    publishHeight((box ?? container).getBoundingClientRect().height);
    const observer = new ResizeObserver(() => {
      publishHeight((box ?? container).getBoundingClientRect().height);
    });
    observer.observe(box ?? container);

    return () => {
      observer.disconnect();
      appHost.remove();
    };
  }, []);
  return createElement("div", { ref, className: "dsh-wechat-app-slot" });
}

/** Sidebar entry icon: two overlapping chat bubbles. */
export function WechatPanelIcon({ size }: { size: number; active: boolean }): ReactNode {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" aria-hidden="true">
      <path
        d="M10 4.5C6.1 4.5 3 7 3 10.1c0 1.7.9 3.2 2.4 4.2L4.7 17l2.9-1.4c.8.2 1.6.3 2.4.3"
        stroke="currentColor"
        strokeWidth="1.7"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
      <path
        d="M15.5 9.3c3 0 5.5 2 5.5 4.6 0 1.5-.8 2.8-2.1 3.7l.6 2.3-2.6-1.3c-.5.1-.9.2-1.4.2-3 0-5.5-2-5.5-4.6s2.5-4.9 5.5-4.9Z"
        stroke="currentColor"
        strokeWidth="1.7"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
      <circle cx="13.8" cy="13.9" r="0.7" fill="currentColor" />
      <circle cx="17.3" cy="13.9" r="0.7" fill="currentColor" />
    </svg>
  );
}
