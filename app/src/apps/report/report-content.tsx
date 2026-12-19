import { useEffect, useMemo, useState, useSyncExternalStore } from "react";
import { Check, Plus } from "lucide-react";
import { ArticleMarkdown } from "../../article-markdown-view.tsx";
import { t } from "../../i18n.ts";
import type { AppsClient } from "../client.ts";
import { todoStore } from "../todo/todo-store.ts";
import { hasReportSections, parseReportSections, reportTodoSourceId } from "./report-sections.ts";

/** Standalone workplace todos use this thread id (the workplace Todo view's scope). */
export const WORKPLACE_TODO_THREAD_ID = "__workplace__";

export type ReportContentProps = {
  content: string;
  /** The report's day, part of the source id that keeps an added todo unique. */
  day: string;
  serverId: string;
  accountId: string;
  /** The chat whose todo list receives the candidates; `__workplace__` for the all-chats report. */
  todoThreadId: string;
  client: AppsClient;
};

/**
 * Readable view of one daily report: a summary, its key points and the
 * possible todos, each of which can be added to the Todo app by hand. Older
 * reports without the structured sections fall back to plain Markdown.
 */
export function ReportContent({ content, day, serverId, accountId, todoThreadId, client }: ReportContentProps) {
  const sections = useMemo(() => parseReportSections(content), [content]);
  const todoScope = useMemo(
    () => ({ serverId, accountId, threadId: todoThreadId }),
    [serverId, accountId, todoThreadId],
  );
  const allTodos = useSyncExternalStore(todoStore.subscribe, todoStore.snapshot);
  const todoState = todoStore.forScope(allTodos, todoScope);
  const [adding, setAdding] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (sections.todos.length > 0) void todoStore.load(client, todoScope);
  }, [client, sections.todos.length, todoScope]);

  const addedIds = useMemo(
    () =>
      new Set(
        todoState.items
          .map((item) => item.sourceMessageId)
          .filter((sourceId): sourceId is string => Boolean(sourceId)),
      ),
    [todoState.items],
  );

  if (!hasReportSections(sections)) return <ArticleMarkdown markdown={content} />;

  const addTodo = (text: string) => {
    const sourceId = reportTodoSourceId(day, text);
    if (adding !== null || addedIds.has(sourceId)) return;
    setAdding(sourceId);
    setError(null);
    void todoStore
      .add(client, todoScope, text, { messageId: sourceId })
      .catch((err) => setError(err instanceof Error ? err.message : t("report.todoAddFailed")))
      .finally(() => setAdding(null));
  };

  return (
    <div className="report-structured">
      {sections.summary && (
        <section className="report-block report-summary">
          <h4>{t("report.sectionSummary")}</h4>
          <p>{sections.summary}</p>
        </section>
      )}
      {sections.points.length > 0 && (
        <section className="report-block">
          <h4>{t("report.sectionPoints")}</h4>
          <ul className="report-points">
            {sections.points.map((point, index) => (
              <li key={index}>{point}</li>
            ))}
          </ul>
        </section>
      )}
      {sections.todos.length > 0 && (
        <section className="report-block">
          <h4>{t("report.sectionTodos")}</h4>
          <ul className="report-todo-list">
            {sections.todos.map((todo, index) => {
              const sourceId = reportTodoSourceId(day, todo);
              const added = addedIds.has(sourceId);
              const busy = adding === sourceId;
              return (
                <li key={index} className="report-todo-item">
                  <span className="report-todo-text">{todo}</span>
                  <button
                    type="button"
                    className={`report-todo-add${added ? " added" : ""}`}
                    disabled={added || adding !== null}
                    title={added ? t("report.todoAdded") : t("report.todoAdd")}
                    onClick={() => addTodo(todo)}
                  >
                    {added ? (
                      <Check size={12} strokeWidth={2.1} aria-hidden="true" />
                    ) : (
                      <Plus size={12} strokeWidth={2.1} aria-hidden="true" />
                    )}
                    <span>{added ? t("report.todoAdded") : busy ? t("report.todoAdding") : t("report.todoAdd")}</span>
                  </button>
                </li>
              );
            })}
          </ul>
        </section>
      )}
      {error && (
        <div className="report-error" role="alert">
          <span>{error}</span>
        </div>
      )}
      {sections.extra && <ArticleMarkdown markdown={sections.extra} />}
    </div>
  );
}
