/**
 * Client half of the agent-wechat client UI plugin.
 *
 * Registers a dedicated main panel hosting the agent-wechat client app plus a
 * sidebar entry that opens it. Registrations are wrapped in `ctx.slots.inject`
 * so they re-run whenever the owning slot declarations remount.
 */

import { WechatPanel, WechatPanelIcon } from "./wechat-app.tsx";
import "./overrides.css";

/** Client services this bundle depends on. */
export const inject = ["slots"];

/** Identifier shared by the main panel key and its sidebar entry. */
export const PANEL_ID = "agentWechat";

/** Sidebar position of the entry among the panel icons. */
export const PANEL_ORDER = 5;

/** Sidebar entry label. */
export const PANEL_LABEL = "AgentWeChat";

/** Apply the client half: register the panel and its sidebar entry. */
export function apply(ctx: {
  slots: {
    inject: (key: string, setup: () => unknown) => unknown;
    register: (options: Record<string, unknown>, component: unknown) => unknown;
  };
}): void {
  ctx.slots.inject("main", () =>
    ctx.slots.register({ name: "main", key: PANEL_ID }, WechatPanel),
  );
  ctx.slots.inject("sidebar.panellist", () =>
    ctx.slots.register(
      {
        name: "sidebar.panellist",
        id: PANEL_ID,
        order: PANEL_ORDER,
        label: PANEL_LABEL,
      },
      WechatPanelIcon,
    ),
  );
}
