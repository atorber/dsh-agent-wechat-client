import { useRef, useState } from "react";
import { Check, LayoutGrid, Sparkles } from "lucide-react";
import { currentLanguage, t } from "./i18n.ts";
import type { Connection } from "./connection.ts";
import type { Account, SessionState } from "./session.ts";
import type { ContactCardTarget } from "./contact-requests.tsx";
import { Button, IconButton } from "./ui.tsx";
import { APP_REGISTRY } from "./apps/registry.ts";
import type { AppId } from "./apps/types.ts";
import { useDismissableLayer } from "./use-dismissable-layer.ts";
import { ConversationAvatar } from "./avatars.tsx";
import { router } from "./router.ts";
import type { Route, ViewRoute } from "./routes.ts";
import { CallHeaderActions } from "./calls/call-entry.tsx";
import type { CallController } from "./calls/call-controller.ts";
import { isWeComContact, isWeComGroupId, weComCompanyName } from "./wecom.ts";

/** The open conversation's header: its name, call buttons, find and details, and the find field. */
export function ChatHeader({
  connection,
  state,
  account,
  here,
  listRoute,
  chatRoute,
  view,
  details,
  minimized,
  selectedName,
  name,
  callController,
  callSplitActive,
  closeCallSplitChat,
  setGroupCallPicker,
  onOpenContact,
  find,
  setFind,
  inChat,
  setInChat,
  sidePanelApp,
  onSelectSidePanelApp,
}: {
  connection: Connection;
  state: SessionState;
  account: Account | undefined;
  here: { server: string; account: string };
  listRoute: Route;
  chatRoute: (thread: string) => Route;
  view: ViewRoute;
  details: boolean;
  minimized?: boolean;
  selectedName: string;
  name: (id: string) => string;
  callController: CallController | null;
  callSplitActive: boolean;
  closeCallSplitChat: () => void;
  setGroupCallPicker: (picker: { groupId: string; groupName: string; callType: "voice" | "video" }) => void;
  onOpenContact?: (contact: ContactCardTarget) => void;
  find: boolean;
  setFind: (find: boolean) => void;
  inChat: string;
  setInChat: (text: string) => void;
  sidePanelApp: AppId | null;
  onSelectSidePanelApp: (appId: AppId) => void;
}) {
  const [appsMenuOpen, setAppsMenuOpen] = useState(false);
  const appsMenuRef = useRef<HTMLDivElement>(null);
  const appsTriggerRef = useRef<HTMLButtonElement>(null);
  useDismissableLayer(appsMenuOpen, {
    isInside: (target) => Boolean(target && appsMenuRef.current?.contains(target)),
    onDismiss: () => setAppsMenuOpen(false),
    onEscapeDismiss: () => {
      setAppsMenuOpen(false);
      appsTriggerRef.current?.focus();
    },
  });
  const isGroup = Boolean(state.selected && (state.selected.endsWith("@chatroom") || isWeComGroupId(state.selected)));
  const isDirectPerson = Boolean(state.selected && state.account && !isGroup && state.selected !== "filehelper" && state.selected !== account?.ownUsername);
  const directContact = isDirectPerson ? state.contacts.find((row) => row.id === state.selected) : undefined;
  const selectedThread = state.selected ? state.threads.find((thread) => thread.id === state.selected) : undefined;
  const wecom = isDirectPerson && isWeComContact({ id: state.selected, classification: directContact?.classification ?? selectedThread?.classification });
  const company = wecom
    ? weComCompanyName((directContact?.classification ?? selectedThread?.classification)?.openIm, currentLanguage(), t("contactsUi.wecomFallback"))
    : null;

  const headingCopy = (
    <div className="chat-heading">
      {minimized ? (
        <div className="chat-heading-title">
          <h2>
            <span>{selectedName || "AgentWechat"}</span>
            {company && <span className="wecom-company">@{company}</span>}
          </h2>
          <span className="chat-minimized-badge">{t("threadFold.minimizedBadge")}</span>
        </div>
      ) : (
        <h2>
          <span>{selectedName || "AgentWechat"}</span>
          {company && <span className="wecom-company">@{company}</span>}
        </h2>
      )}
      <p>
        {state.selected === "filehelper"
          ? t("main.notesYourself")
          : state.selected
            ? isGroup
              ? t("main.groupConversation")
              : t("main.wechatConversation")
            : t("main.chooseConversation")}
      </p>
    </div>
  );

  const selectedId = state.selected;
  const accountId = state.account;

  return (
    <header className="chat-header">
      <Button icon="back" label={t("main.backConversations")} className="back-btn" onClick={() => router.up(listRoute)} />
      {isDirectPerson && onOpenContact && selectedId && accountId ? (
        <button
          type="button"
          className="chat-header-identity"
          aria-label={t("contactsUi.openContactCard", { name: selectedName })}
          onClick={() =>
            onOpenContact({
              id: selectedId,
              displayName: selectedName,
              nickname: directContact?.nickname,
              alias: directContact?.alias,
            })
          }
        >
          <ConversationAvatar connection={connection} account={accountId} username={selectedId} name={selectedName} members={selectedThread?.avatarMembers} />
          {headingCopy}
        </button>
      ) : (
        <>
          {selectedId && accountId && (
            <ConversationAvatar connection={connection} account={accountId} username={selectedId} name={selectedName} members={selectedThread?.avatarMembers} />
          )}
          {headingCopy}
        </>
      )}
      <div className="header-actions">
        {state.selected && (
          <IconButton
            className={sidePanelApp === "assistant" ? "active" : undefined}
            label={t("sidePanel.apps.assistant.label")}
            aria-pressed={sidePanelApp === "assistant"}
            onClick={() => onSelectSidePanelApp("assistant")}
          >
            <Sparkles size={18} strokeWidth={1.7} />
          </IconButton>
        )}
        {callController && !callSplitActive && (
          <CallHeaderActions
            controller={callController}
            threadId={state.selected}
            threadName={selectedName}
            ownUsername={account?.ownUsername}
            resolveName={name}
            onOpenGroupPicker={(callType) =>
              setGroupCallPicker({
                groupId: state.selected!,
                groupName: selectedName,
                callType,
              })
            }
          />
        )}
        <Button
          icon="search"
          label={t("main.findConversation")}
          onClick={() => {
            setFind(!find);
            setInChat("");
          }}
        />
        <Button
          icon="panel"
          label={t("main.conversationDetails")}
          onClick={() =>
            details
              ? router.up(chatRoute(view.name === "info" ? view.thread : state.selected!))
              : state.selected && router.push({ name: "info", ...here, thread: state.selected })
          }
        />
        {state.selected && (
          <div className="side-panel-menu-anchor" ref={appsMenuRef}>
            <IconButton
              ref={appsTriggerRef}
              className={appsMenuOpen || sidePanelApp ? "active" : undefined}
              label={t("sidePanel.appsMenu")}
              aria-haspopup="menu"
              aria-expanded={appsMenuOpen}
              onClick={() => setAppsMenuOpen((open) => !open)}
            >
              <LayoutGrid size={18} strokeWidth={1.7} />
            </IconButton>
            {appsMenuOpen && (
              <div className="side-panel-app-menu" role="menu" aria-label={t("sidePanel.appsMenu")}>
                <div className="side-panel-app-menu-title">{t("sidePanel.appsMenu")}</div>
                {APP_REGISTRY.map((app) => {
                  const AppIcon = app.icon;
                  const active = sidePanelApp === app.id;
                  return (
                    <button
                      key={app.id}
                      type="button"
                      role="menuitem"
                      className={`side-panel-app-menu-item${active ? " active" : ""}`}
                      onClick={() => {
                        setAppsMenuOpen(false);
                        onSelectSidePanelApp(app.id);
                      }}
                    >
                      <span className="side-panel-app-menu-item-icon" aria-hidden="true">
                        <AppIcon size={16} strokeWidth={1.75} />
                      </span>
                      <span className="side-panel-app-menu-item-label">{app.label()}</span>
                      {active && (
                        <span className="side-panel-app-menu-item-check" aria-hidden="true">
                          <Check size={14} strokeWidth={2.2} />
                        </span>
                      )}
                    </button>
                  );
                })}
              </div>
            )}
          </div>
        )}
        {callSplitActive && <Button icon="close" label={t("calls.closeChat")} onClick={closeCallSplitChat} />}
      </div>
      {find && (
        <label className="search conversation-search">
          <input
            aria-label={t("main.findChat")}
            placeholder={t("main.findChat2")}
            autoFocus
            maxLength={64}
            value={inChat}
            onChange={(e) => setInChat(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Escape") {
                setInChat("");
                setFind(false);
              }
            }}
          />
        </label>
      )}
    </header>
  );
}
