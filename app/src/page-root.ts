/**
 * The element that carries the app's page-level state classes.
 *
 * Standalone, the client UI is the whole page, so page-level state such as
 * "the onboarding screens are showing" belongs on `document.body`, where the
 * stylesheet's `.onboarding-active` rule expects it.
 *
 * Embedded in the DSH Web GUI, the app shares the page with the host: putting
 * those classes on `document.body` would restyle the host document and, for
 * `.onboarding-active` in particular, replace the host's scrolling layout. The
 * plugin host therefore publishes its own element here, and the app keeps its
 * page-level state on that element instead. Nothing is published when the app
 * runs standalone, so the fallback keeps the original behaviour.
 */
declare global {
  // eslint-disable-next-line no-var
  var __AGENT_WECHAT_PAGE_ROOT__: Element | undefined;
}

/** Element receiving page-level state classes. */
export function pageRoot(): Element {
  return globalThis.__AGENT_WECHAT_PAGE_ROOT__ ?? document.body;
}
