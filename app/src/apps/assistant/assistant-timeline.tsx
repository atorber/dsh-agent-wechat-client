import { useState } from "react";
import { AlertCircle, Check, Copy, CornerDownLeft, ListTodo, RefreshCw, ShieldAlert, Sparkles, Wrench } from "lucide-react";
import { ArticleMarkdown } from "../../article-markdown-view.tsx";
import { t } from "../../i18n.ts";
import { Spinner } from "../../primitives/spinner.tsx";
import type { AppsClient } from "../client.ts";
import { todoStore } from "../todo/todo-store.ts";
import type { AppChatBridge, AppScope } from "../types.ts";
import { assistantStore } from "./assistant-store.ts";
import type {
  ApprovalOutcome,
  ApprovalRequestPayload,
  AskUserQuestionAnswerItem,
  AskUserQuestionItem,
  AssistantRuntimeStatus,
  AssistantTimelineEvent,
  QuestionRequestPayload,
} from "./assistant-types.ts";

export type AssistantTimelineProps = {
  scope: AppScope;
  client: AppsClient;
  chatBridge?: AppChatBridge;
  conversationTitle: string;
  events: AssistantTimelineEvent[];
  running: boolean;
  loading: boolean;
  runtime: AssistantRuntimeStatus | null;
  resolvingRequestIds: string[];
  onQuickPrompt: (prompt: string) => void;
  onRetryStatus: () => void;
};

/** Renders the AI Assistant conversation timeline, tool activity, and inline approval cards. */
export function AssistantTimeline({
  scope,
  client,
  chatBridge,
  conversationTitle,
  events,
  running,
  loading,
  runtime,
  resolvingRequestIds,
  onQuickPrompt,
  onRetryStatus,
}: AssistantTimelineProps) {
  const resolvedApprovals = new Map<string, ApprovalOutcome>();
  const resolvedQuestions = new Set<string>();
  const toolResults = new Map<string, string>();

  for (const event of events) {
    if (event.kind === "approval_resolved") resolvedApprovals.set(event.payload.requestId, event.payload.outcome);
    if (event.kind === "question_resolved") resolvedQuestions.add(event.payload.requestId);
    if (event.kind === "tool_result" && event.payload.callId) toolResults.set(event.payload.callId, event.payload.preview ?? "");
  }

  const unavailable = runtime && runtime.availability !== "ready";

  if (loading && events.length === 0) {
    return (
      <div className="side-panel-placeholder" role="status">
        <Spinner size="md" />
        <p>{t("assistant.loading")}</p>
      </div>
    );
  }

  if (unavailable && events.length === 0) {
    return (
      <div className="side-panel-placeholder" role="alert">
        <span className="side-panel-placeholder-icon assistant-unavailable-icon" aria-hidden="true">
          <AlertCircle size={22} strokeWidth={1.6} />
        </span>
        <h3>{t("assistant.unavailableTitle")}</h3>
        <p>{runtime.reason || t("assistant.unavailableHint")}</p>
        <button type="button" className="assistant-secondary-btn" onClick={onRetryStatus}>
          <RefreshCw size={13} strokeWidth={1.8} aria-hidden="true" />
          <span>{t("assistant.retry")}</span>
        </button>
      </div>
    );
  }

  if (events.length === 0) {
    return (
      <div className="assistant-empty">
        <span className="side-panel-placeholder-icon" aria-hidden="true">
          <Sparkles size={22} strokeWidth={1.6} />
        </span>
        <h3>{t("assistant.emptyTitle")}</h3>
        <p>{t("assistant.emptyHint", { name: conversationTitle })}</p>
        {chatBridge && (
          <div className="assistant-quick-prompts">
            <button type="button" className="assistant-chip-btn" onClick={() => onQuickPrompt(t("assistant.promptSummarize"))}>
              {t("assistant.chipSummarize")}
            </button>
            <button type="button" className="assistant-chip-btn" onClick={() => onQuickPrompt(t("assistant.promptDraftReply"))}>
              {t("assistant.chipDraftReply")}
            </button>
            <button type="button" className="assistant-chip-btn" onClick={() => onQuickPrompt(t("assistant.promptExtractTodos"))}>
              {t("assistant.chipExtractTodos")}
            </button>
          </div>
        )}
      </div>
    );
  }

  return (
    <div className="assistant-timeline">
      {unavailable && (
        <div className="assistant-banner-warn" role="alert">
          <AlertCircle size={14} strokeWidth={1.9} aria-hidden="true" />
          <span>{runtime.reason || t("assistant.unavailableHint")}</span>
        </div>
      )}
      {events.map((event) => {
        switch (event.kind) {
          case "user_message":
            return (
              <div key={event.seq} className="assistant-msg assistant-msg-user">
                {event.payload.quotedMessage && (
                  <div className="assistant-msg-quote">
                    <span className="assistant-msg-quote-sender">{event.payload.quotedMessage.senderName || t("assistant.quotedFallback")}</span>
                    <span className="assistant-msg-quote-text">{event.payload.quotedMessage.text}</span>
                  </div>
                )}
                <p className="assistant-msg-user-text">{event.payload.text}</p>
                {typeof event.payload.contextCount === "number" && event.payload.contextCount > 0 && (
                  <span className="assistant-msg-meta">{t("assistant.contextCount", { count: event.payload.contextCount })}</span>
                )}
              </div>
            );
          case "assistant_message":
            return (
              <AssistantReplyCard
                key={event.seq}
                text={event.payload.text}
                reasoning={event.payload.reasoning}
                scope={scope}
                client={client}
                chatBridge={chatBridge}
              />
            );
          case "tool_call":
            return (
              <details key={event.seq} className="assistant-tool-card">
                <summary className="assistant-tool-summary">
                  <Wrench size={13} strokeWidth={1.8} aria-hidden="true" />
                  <span>{event.payload.name}</span>
                </summary>
                <div className="assistant-tool-body">
                  {event.payload.argumentsPreview && <pre>{event.payload.argumentsPreview}</pre>}
                  {event.payload.callId && toolResults.has(event.payload.callId) && <pre>{toolResults.get(event.payload.callId)}</pre>}
                </div>
              </details>
            );
          case "approval_request":
            return (
              <ApprovalCard
                key={event.seq}
                payload={event.payload}
                resolved={resolvedApprovals.get(event.payload.requestId)}
                busy={resolvingRequestIds.includes(event.payload.requestId)}
                onDecide={(outcome) => void assistantStore.respondApproval(client, scope, event.payload.requestId, outcome)}
              />
            );
          case "question_request":
            return (
              <QuestionCard
                key={event.seq}
                payload={event.payload}
                resolved={resolvedQuestions.has(event.payload.requestId)}
                busy={resolvingRequestIds.includes(event.payload.requestId)}
                onSubmit={(answers) => void assistantStore.respondQuestion(client, scope, event.payload.requestId, { cancelled: false, answers })}
                onCancel={() => void assistantStore.respondQuestion(client, scope, event.payload.requestId, { cancelled: true })}
              />
            );
          case "turn_error":
            return (
              <div key={event.seq} className="assistant-error-card" role="alert">
                <AlertCircle size={14} strokeWidth={1.9} aria-hidden="true" />
                <span>{event.payload.message}</span>
              </div>
            );
          case "status":
            if (event.payload.stopped) {
              return (
                <div key={event.seq} className="assistant-status-note">
                  {t("assistant.stoppedNotice")}
                </div>
              );
            }
            return null;
          default:
            return null;
        }
      })}
      {running && (
        <div className="assistant-running-indicator" role="status">
          <Spinner size="xs" tone="accent" />
          <span>{t("assistant.thinking")}</span>
        </div>
      )}
    </div>
  );
}

function AssistantReplyCard({
  text,
  reasoning,
  scope,
  client,
  chatBridge,
}: {
  text: string;
  reasoning?: string;
  scope: AppScope;
  client: AppsClient;
  chatBridge?: AppChatBridge;
}) {
  const [notice, setNotice] = useState<string | null>(null);
  const flash = (msg: string) => {
    setNotice(msg);
    setTimeout(() => setNotice((cur) => (cur === msg ? null : cur)), 2000);
  };

  return (
    <article className="assistant-msg assistant-msg-assistant">
      {reasoning && (
        <details className="assistant-thinking">
          <summary>{t("assistant.reasoningLabel")}</summary>
          <p>{reasoning}</p>
        </details>
      )}
      {text && (
        <div className="assistant-markdown">
          <ArticleMarkdown markdown={text} />
        </div>
      )}
      {text && (
        <div className="assistant-msg-actions">
          <button
            type="button"
            className="assistant-action-btn"
            onClick={() => {
              void navigator.clipboard
                ?.writeText(text)
                .then(() => flash(t("assistant.copied")))
                .catch(() => {});
            }}
          >
            <Copy size={12} strokeWidth={1.8} aria-hidden="true" />
            <span>{t("assistant.copy")}</span>
          </button>
          {chatBridge && (
            <button
              type="button"
              className="assistant-action-btn"
              onClick={() => {
                chatBridge.insertDraft(text);
                flash(t("assistant.inserted"));
              }}
            >
              <CornerDownLeft size={12} strokeWidth={1.8} aria-hidden="true" />
              <span>{t("assistant.insertDraft")}</span>
            </button>
          )}
          <button
            type="button"
            className="assistant-action-btn"
            onClick={() => {
              const snippet = text.split("\n")[0]?.trim() || text.slice(0, 200);
              void todoStore
                .add(client, scope, snippet)
                .then(() => flash(t("todos.added")))
                .catch(() => flash(t("todos.saveFailed")));
            }}
          >
            <ListTodo size={12} strokeWidth={1.8} aria-hidden="true" />
            <span>{t("assistant.addTodo")}</span>
          </button>
          {notice && (
            <span className="assistant-action-notice" role="status">
              <Check size={11} strokeWidth={2.4} aria-hidden="true" />
              {notice}
            </span>
          )}
        </div>
      )}
    </article>
  );
}

function ApprovalCard({
  payload,
  resolved,
  busy,
  onDecide,
}: {
  payload: ApprovalRequestPayload;
  resolved?: ApprovalOutcome;
  busy: boolean;
  onDecide: (outcome: ApprovalOutcome) => void;
}) {
  return (
    <section className="assistant-approval-card" aria-label={t("assistant.approvalTitle")}>
      <div className="assistant-approval-head">
        <ShieldAlert size={15} strokeWidth={1.9} aria-hidden="true" />
        <span>{t("assistant.approvalTitle")}</span>
        <code className="assistant-approval-tool">{payload.toolName}</code>
      </div>
      {payload.reason && <p className="assistant-approval-reason">{payload.reason}</p>}
      {resolved ? (
        <span className="assistant-approval-resolved">{resolved === "allowed-once" ? t("assistant.approvalAllowed") : t("assistant.approvalDenied")}</span>
      ) : (
        <div className="assistant-approval-actions">
          <button type="button" className="assistant-primary-btn" disabled={busy} onClick={() => onDecide("allowed-once")}>
            {t("assistant.allowOnce")}
          </button>
          <button type="button" className="assistant-secondary-btn" disabled={busy} onClick={() => onDecide("rejected")}>
            {t("assistant.deny")}
          </button>
        </div>
      )}
    </section>
  );
}

function QuestionCard({
  payload,
  resolved,
  busy,
  onSubmit,
  onCancel,
}: {
  payload: QuestionRequestPayload;
  resolved: boolean;
  busy: boolean;
  onSubmit: (answers: AskUserQuestionAnswerItem[]) => void;
  onCancel: () => void;
}) {
  const [selected, setSelected] = useState<Record<string, string[]>>({});
  const toggle = (item: AskUserQuestionItem, label: string) => {
    setSelected((prev) => {
      const current = prev[item.id] ?? [];
      if (item.multiSelect) {
        return {
          ...prev,
          [item.id]: current.includes(label) ? current.filter((v) => v !== label) : [...current, label],
        };
      }
      return { ...prev, [item.id]: [label] };
    });
  };

  return (
    <section className="assistant-approval-card" aria-label={t("assistant.questionTitle")}>
      <div className="assistant-approval-head">
        <Sparkles size={14} strokeWidth={1.9} aria-hidden="true" />
        <span>{t("assistant.questionTitle")}</span>
      </div>
      {payload.questions.map((item) => (
        <div key={item.id} className="assistant-question-block">
          <p className="assistant-approval-reason">{item.question}</p>
          {item.options && item.options.length > 0 && !resolved && (
            <div className="assistant-question-options">
              {item.options.map((opt) => {
                const active = (selected[item.id] ?? []).includes(opt.label);
                return (
                  <button
                    key={opt.label}
                    type="button"
                    className={`assistant-chip-btn${active ? " active" : ""}`}
                    aria-pressed={active}
                    onClick={() => toggle(item, opt.label)}
                  >
                    {opt.label}
                  </button>
                );
              })}
            </div>
          )}
        </div>
      ))}
      {resolved ? (
        <span className="assistant-approval-resolved">{t("assistant.questionAnswered")}</span>
      ) : (
        <div className="assistant-approval-actions">
          <button
            type="button"
            className="assistant-primary-btn"
            disabled={busy}
            onClick={() =>
              onSubmit(
                payload.questions.map((q) => ({
                  id: q.id,
                  selected: selected[q.id] ?? [],
                })),
              )
            }
          >
            {t("assistant.submitAnswer")}
          </button>
          <button type="button" className="assistant-secondary-btn" disabled={busy} onClick={onCancel}>
            {t("assistant.dismiss")}
          </button>
        </div>
      )}
    </section>
  );
}
