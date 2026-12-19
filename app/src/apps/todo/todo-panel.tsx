import { useEffect, useState, useSyncExternalStore } from "react";
import { Check, ListTodo, Plus, RefreshCw, Trash2 } from "lucide-react";
import { emojiText } from "../../emoji-text.ts";
import { t } from "../../i18n.ts";
import { IconButton } from "../../primitives/icon-button.tsx";
import { Spinner } from "../../primitives/spinner.tsx";
import type { AppsClient } from "../client.ts";
import type { AppPanelProps, AppScope } from "../types.ts";
import { todoStore, type TodoItem } from "./todo-store.ts";
import "./todo-panel.css";

/** Right-side panel app listing and managing todos stored in `apps-service`. */
export function TodoPanel({ scope, conversationTitle, client }: AppPanelProps) {
  const [draft, setDraft] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [submitError, setSubmitError] = useState<string | null>(null);
  const allTodos = useSyncExternalStore(todoStore.subscribe, todoStore.snapshot);
  const threadState = todoStore.forScope(allTodos, scope);
  const { items, status, error } = threadState;
  const pending = items.filter((item) => !item.completed);
  const completed = items.filter((item) => item.completed);
  const contextLabel = conversationTitle.trim() || t("sidePanel.title");
  const { serverId, accountId, threadId } = scope;

  useEffect(() => {
    void todoStore.load(client, { serverId, accountId, threadId });
  }, [client, serverId, accountId, threadId]);

  const submitDraft = () => {
    const trimmed = draft.trim();
    if (!trimmed || submitting) return;
    setSubmitting(true);
    setSubmitError(null);
    void todoStore
      .add(client, scope, trimmed)
      .then(() => setDraft(""))
      .catch((err) => setSubmitError(err instanceof Error ? err.message : t("todos.saveFailed")))
      .finally(() => setSubmitting(false));
  };

  return (
    <div className="todo-panel">
      <form
        className="todo-add-form"
        onSubmit={(event) => {
          event.preventDefault();
          submitDraft();
        }}
      >
        <input
          type="text"
          className="todo-add-input"
          value={draft}
          maxLength={240}
          disabled={submitting}
          placeholder={t("todos.addPlaceholder")}
          aria-label={t("todos.addPlaceholder")}
          onChange={(event) => {
            setDraft(event.target.value);
            if (submitError) setSubmitError(null);
          }}
        />
        <IconButton size="sm" variant="surface" className="todo-add-submit" label={t("todos.addButton")} type="submit" disabled={!draft.trim() || submitting}>
          <Plus size={16} strokeWidth={2} />
        </IconButton>
      </form>

      {(submitError || (error && items.length > 0)) && (
        <div className="todo-inline-error" role="alert">
          <span>{submitError || error}</span>
        </div>
      )}

      {status === "loading" && items.length === 0 ? (
        <div className="side-panel-placeholder" role="status">
          <Spinner size="md" />
          <p>{t("todos.loading")}</p>
        </div>
      ) : status === "error" && items.length === 0 ? (
        <div className="side-panel-placeholder" role="alert">
          <span className="side-panel-placeholder-icon" aria-hidden="true">
            <ListTodo size={22} strokeWidth={1.6} />
          </span>
          <h3>{t("todos.loadFailed")}</h3>
          <p>{error || t("todos.emptyHint", { name: contextLabel })}</p>
          <button type="button" className="todo-retry-btn" onClick={() => void todoStore.load(client, scope, true)}>
            <RefreshCw size={13} strokeWidth={1.8} aria-hidden="true" />
            <span>{t("todos.retry")}</span>
          </button>
        </div>
      ) : items.length === 0 ? (
        <div className="side-panel-placeholder">
          <span className="side-panel-placeholder-icon" aria-hidden="true">
            <ListTodo size={22} strokeWidth={1.6} />
          </span>
          <h3>{t("todos.emptyTitle")}</h3>
          <p>{t("todos.emptyHint", { name: contextLabel })}</p>
        </div>
      ) : (
        <div className="todo-sections">
          {pending.length > 0 && (
            <section className="todo-section" aria-label={t("todos.pendingSection")}>
              <div className="todo-section-header">
                <span>{t("todos.pendingCount", { count: pending.length })}</span>
              </div>
              <ul className="todo-list">
                {pending.map((item) => (
                  <TodoRow key={item.id} item={item} client={client} scope={scope} />
                ))}
              </ul>
            </section>
          )}

          {completed.length > 0 && (
            <section className="todo-section todo-section-completed" aria-label={t("todos.completedSection")}>
              <div className="todo-section-header">
                <span>{t("todos.completedCount", { count: completed.length })}</span>
                <button type="button" className="todo-clear-btn" onClick={() => void todoStore.clearCompleted(client, scope)}>
                  {t("todos.clearCompleted")}
                </button>
              </div>
              <ul className="todo-list">
                {completed.map((item) => (
                  <TodoRow key={item.id} item={item} client={client} scope={scope} />
                ))}
              </ul>
            </section>
          )}
        </div>
      )}
    </div>
  );
}

function TodoRow({ item, client, scope }: { item: TodoItem; client: AppsClient; scope: AppScope }) {
  return (
    <li className={`todo-row${item.completed ? " completed" : ""}`}>
      <label className="todo-checkbox-wrap">
        <input
          type="checkbox"
          className="todo-checkbox-input"
          checked={item.completed}
          aria-label={item.completed ? t("todos.markIncomplete") : t("todos.markComplete")}
          onChange={() => void todoStore.toggle(client, scope, item.id, !item.completed)}
        />
        <span className="todo-checkbox" aria-hidden="true">
          {item.completed && <Check size={12} strokeWidth={2.6} />}
        </span>
      </label>
      <div className="todo-row-body">
        <span className="todo-row-text">{emojiText(item.text)}</span>
        {item.sourceSenderName && <span className="todo-row-meta">{t("todos.fromSender", { name: emojiText(item.sourceSenderName) })}</span>}
      </div>
      <IconButton size="xs" className="todo-row-delete" label={t("todos.deleteItem")} onClick={() => void todoStore.remove(client, scope, item.id)}>
        <Trash2 size={14} strokeWidth={1.7} />
      </IconButton>
    </li>
  );
}
