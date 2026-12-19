import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { Paperclip, Plus, Send, Square, Trash2 } from "lucide-react";
import { t } from "../../i18n.ts";
import { CloseButton, IconButton } from "../../primitives/icon-button.tsx";
import type { AppPanelProps } from "../types.ts";
import { assistantStore } from "./assistant-store.ts";
import { AssistantTimeline } from "./assistant-timeline.tsx";
import "./assistant-panel.css";

const RECENT_CONTEXT_LIMIT = 30;
/** The server's placeholder for a session that has no generated title yet (`DEFAULT_SESSION_TITLE`). */
const DEFAULT_SESSION_TITLE = "New conversation";

/** Default assistant conversation names follow the chat the panel was opened from. */
function chatSessionTitle(conversationTitle: string, isGroup: boolean | undefined): string | undefined {
  const name = conversationTitle.trim();
  if (!name) return undefined;
  return isGroup ? t("assistant.chatTitleGroup", { name }) : t("assistant.chatTitleDirect", { name });
}

/** Right-side panel app connecting the active chat to a DSH-backed AI assistant. */
export function AssistantPanel({ scope, conversationTitle, client, chatBridge }: AppPanelProps) {
  const [draft, setDraft] = useState("");
  const composingRef = useRef(false);
  const scrollRef = useRef<HTMLDivElement>(null);
  const state = useSyncExternalStore(assistantStore.subscribe, assistantStore.snapshot);
  const thread = assistantStore.forScope(state, scope);
  const activeSession = thread.sessions.find((s) => s.id === thread.activeSessionId) ?? null;
  const running = activeSession?.status === "running";
  const { serverId, accountId, threadId } = scope;
  const contextLabel = conversationTitle.trim() || t("sidePanel.title");
  const defaultSessionTitle = chatSessionTitle(conversationTitle, chatBridge?.isGroup);

  useEffect(() => {
    void assistantStore.loadStatus(client);
  }, [client]);

  useEffect(() => {
    const currentScope = { serverId, accountId, threadId };
    void assistantStore.loadScope(client, currentScope);
    return () => {
      assistantStore.stopPolling(currentScope);
    };
  }, [client, serverId, accountId, threadId]);

  const eventCount = thread.events.length;
  useEffect(() => {
    const node = scrollRef.current;
    if (node && (eventCount > 0 || running)) {
      node.scrollTop = node.scrollHeight;
    }
  }, [eventCount, running]);

  const submitPrompt = (text: string) => {
    const trimmed = text.trim();
    if (!trimmed || thread.sending || running) return;
    const context = thread.attachChatContext && chatBridge ? chatBridge.getRecentMessages(RECENT_CONTEXT_LIMIT) : undefined;
    void assistantStore.sendPrompt(client, scope, trimmed, context, defaultSessionTitle).then((ok) => {
      if (ok && text === draft) setDraft("");
    });
  };

  const modelOptions = (state.runtime?.providers ?? []).flatMap((provider) =>
    provider.models.map((model) => ({
      value: `${provider.id}::${model}`,
      provider: provider.id,
      model,
      label: `${provider.displayName} / ${model}`,
    })),
  );
  const currentModelValue = state.runtime ? `${state.runtime.provider}::${state.runtime.model}` : "";

  return (
    <div className="assistant-panel">
      <div className="assistant-toolbar">
        <select
          className="assistant-session-select"
          aria-label={t("assistant.sessionSelect")}
          value={thread.activeSessionId ?? ""}
          onChange={(event) => {
            const nextId = event.target.value;
            if (nextId) void assistantStore.selectSession(client, scope, nextId);
          }}
        >
          {thread.sessions.length === 0 && <option value="">{t("assistant.newSession")}</option>}
          {thread.sessions.map((session) => (
            <option key={session.id} value={session.id}>
              {session.title === DEFAULT_SESSION_TITLE ? t("assistant.newSession") : session.title}
            </option>
          ))}
        </select>
        <IconButton
          size="xs"
          label={t("assistant.newSession")}
          onClick={() => void assistantStore.createSession(client, scope, defaultSessionTitle)}
        >
          <Plus size={15} strokeWidth={1.9} />
        </IconButton>
        {activeSession && (
          <IconButton size="xs" label={t("assistant.deleteSession")} onClick={() => void assistantStore.deleteSession(client, scope, activeSession.id)}>
            <Trash2 size={14} strokeWidth={1.8} />
          </IconButton>
        )}
      </div>

      {modelOptions.length > 0 && (
        <div className="assistant-model-row">
          <select
            className="assistant-model-select"
            aria-label={t("assistant.modelSelect")}
            value={currentModelValue}
            disabled={running}
            onChange={(event) => {
              const [provider, model] = event.target.value.split("::");
              if (provider && model) void assistantStore.updateModel(client, provider, model);
            }}
          >
            {modelOptions.map((opt) => (
              <option key={opt.value} value={opt.value}>
                {opt.label}
              </option>
            ))}
          </select>
        </div>
      )}

      {thread.error && (
        <div className="todo-inline-error" role="alert">
          <span>{thread.error}</span>
        </div>
      )}

      <div className="assistant-scroll" ref={scrollRef}>
        <AssistantTimeline
          scope={scope}
          client={client}
          chatBridge={chatBridge}
          conversationTitle={contextLabel}
          events={thread.events}
          running={running}
          loading={thread.status === "loading"}
          runtime={state.runtime}
          resolvingRequestIds={thread.resolvingRequestIds}
          onQuickPrompt={submitPrompt}
          onRetryStatus={() => void assistantStore.loadStatus(client)}
        />
      </div>

      <div className="assistant-composer">
        {thread.stagedQuote && (
          <div className="assistant-staged-quote">
            <div className="assistant-staged-quote-body">
              <span className="assistant-staged-quote-sender">{thread.stagedQuote.senderName || t("assistant.quotedFallback")}</span>
              <span className="assistant-staged-quote-text">{thread.stagedQuote.text}</span>
            </div>
            <CloseButton size="2xs" label={t("assistant.clearQuote")} onClick={() => assistantStore.clearQuote(scope)} />
          </div>
        )}

        {chatBridge && (
          <button
            type="button"
            aria-pressed={thread.attachChatContext}
            className={`assistant-context-toggle${thread.attachChatContext ? " active" : ""}`}
            onClick={() => assistantStore.setAttachChatContext(scope, !thread.attachChatContext)}
          >
            <Paperclip size={12} strokeWidth={1.9} aria-hidden="true" />
            <span>{t("assistant.attachContext", { count: RECENT_CONTEXT_LIMIT })}</span>
          </button>
        )}

        <form
          className="assistant-input-row"
          onSubmit={(event) => {
            event.preventDefault();
            submitPrompt(draft);
          }}
        >
          <textarea
            className="assistant-textarea"
            rows={2}
            value={draft}
            disabled={thread.sending}
            placeholder={t("assistant.placeholder")}
            aria-label={t("assistant.placeholder")}
            onChange={(event) => setDraft(event.target.value)}
            onCompositionStart={() => {
              composingRef.current = true;
            }}
            onCompositionEnd={() => {
              composingRef.current = false;
            }}
            onKeyDown={(event) => {
              if (event.key === "Enter" && !event.shiftKey && !composingRef.current) {
                event.preventDefault();
                submitPrompt(draft);
              }
            }}
          />
          {running ? (
            <IconButton
              size="sm"
              variant="surface"
              className="assistant-send-btn assistant-stop-btn"
              label={t("assistant.stop")}
              disabled={thread.stopping}
              onClick={() => void assistantStore.stopTurn(client, scope)}
            >
              <Square size={13} strokeWidth={2.2} fill="currentColor" />
            </IconButton>
          ) : (
            <IconButton
              size="sm"
              variant="surface"
              className="assistant-send-btn"
              label={t("assistant.send")}
              type="submit"
              disabled={!draft.trim() || thread.sending}
            >
              <Send size={15} strokeWidth={1.9} />
            </IconButton>
          )}
        </form>
      </div>
    </div>
  );
}
