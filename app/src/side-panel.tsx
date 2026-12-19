import { Maximize2, Minimize2, PanelRightClose } from "lucide-react";
import { t } from "./i18n.ts";
import { CloseButton, IconButton } from "./primitives/icon-button.tsx";
import type { AppsClient } from "./apps/client.ts";
import { APP_REGISTRY, getApp } from "./apps/registry.ts";
import type { AppChatBridge, AppId, AppScope } from "./apps/types.ts";
import "./side-panel.css";

export type SidePanelProps = {
  /** Selected app to display in the docked right-side panel. */
  appId: AppId;
  /** Conversation scope isolating per-chat app data. */
  scope: AppScope;
  /** Shared client communicating with `apps-service`. */
  client: AppsClient;
  /** Active conversation display name used for context copy. */
  conversationTitle: string;
  /** Optional controlled bridge to the active conversation's messages and draft composer. */
  chatBridge?: AppChatBridge;
  /** Whether the panel is widened to its expanded layout. */
  expanded: boolean;
  /** Toggle between default and expanded panel widths. */
  onToggleExpand: () => void;
  /** Collapse/close the right-side panel. */
  onClose: () => void;
};

/**
 * Docked 4th-column right-side panel placed alongside `.workspace` in `.shell`.
 * Hosts any registered app from `APP_REGISTRY` with a shared tab header and resize/close controls.
 */
export function SidePanel({ appId, scope, client, conversationTitle, chatBridge, expanded, onToggleExpand, onClose }: SidePanelProps) {
  const app = getApp(appId) ?? APP_REGISTRY[0];
  const AppIcon = app.icon;
  const appTitle = app.label();
  const contextLabel = conversationTitle.trim() || t("sidePanel.title");
  const Panel = app.Panel;

  return (
    <aside className={`side-panel${expanded ? " side-panel-expanded" : ""}`} aria-label={appTitle}>
      <header className="side-panel-header">
        <div className="side-panel-tab" title={appTitle}>
          <span className="side-panel-tab-icon" aria-hidden="true">
            <AppIcon size={13} strokeWidth={1.9} />
          </span>
          <span className="side-panel-tab-title">{appTitle}</span>
          <CloseButton className="side-panel-tab-close" size="2xs" label={t("sidePanel.close")} onClick={onClose} />
        </div>
        <div className="side-panel-actions">
          <IconButton size="sm" label={expanded ? t("sidePanel.restoreWidth") : t("sidePanel.expandWidth")} aria-pressed={expanded} onClick={onToggleExpand}>
            {expanded ? <Minimize2 size={16} strokeWidth={1.7} /> : <Maximize2 size={16} strokeWidth={1.7} />}
          </IconButton>
          <IconButton size="sm" label={t("sidePanel.close")} onClick={onClose}>
            <PanelRightClose size={17} strokeWidth={1.7} />
          </IconButton>
        </div>
      </header>
      <div className="side-panel-body">
        {Panel ? (
          <Panel scope={scope} conversationTitle={contextLabel} client={client} chatBridge={chatBridge} />
        ) : (
          <div className="side-panel-placeholder">
            <span className="side-panel-placeholder-icon" aria-hidden="true">
              <AppIcon size={22} strokeWidth={1.6} />
            </span>
            <h3>{appTitle}</h3>
            <p>{app.description(contextLabel)}</p>
          </div>
        )}
      </div>
    </aside>
  );
}
