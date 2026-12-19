import { useEffect, useMemo, useState, useSyncExternalStore } from "react";
import { ArrowLeft, ChevronRight, MessageCircleMore, Newspaper, RefreshCw, Sparkles } from "lucide-react";
import type { AppsClient } from "../apps/client.ts";
import { ReportContent, WORKPLACE_TODO_THREAD_ID } from "../apps/report/report-content.tsx";
import type { ReportDigest } from "../apps/report/report-source.ts";
import { reportGenerationKey, reportPreview, reportStore, type ReportDocument } from "../apps/report/report-store.ts";
import { t } from "../i18n.ts";
import { IconButton } from "../primitives/icon-button.tsx";
import { Spinner } from "../primitives/spinner.tsx";

export type WorkplaceReportViewProps = {
  serverId: string;
  accountId: string;
  client: AppsClient;
  resolveThreadName: (threadId: string) => string;
  onBack: () => void;
  onOpenChat: (threadId: string) => void;
  collectReportDigest: (since: number, until: number) => Promise<ReportDigest>;
};

function localDay(date: Date): string {
  const year = String(date.getFullYear());
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
}

function clockTime(timestamp: number): string {
  const date = new Date(timestamp);
  if (!Number.isFinite(date.getTime())) return "--:--";
  return `${String(date.getHours()).padStart(2, "0")}:${String(date.getMinutes()).padStart(2, "0")}`;
}

/** Local calendar-day bounds for a `YYYY-MM-DD` day, in epoch milliseconds. */
function dayRange(day: string): [number, number] {
  const [year, month, date] = day.split("-").map(Number);
  return [new Date(year!, month! - 1, date!).getTime(), new Date(year!, month! - 1, date! + 1).getTime()];
}

function reportScopeLabel(report: ReportDocument, resolveThreadName: (threadId: string) => string): string {
  if (!report.threadId) return t("report.scopeAll");
  const name = report.threadName?.trim() || resolveThreadName(report.threadId) || report.threadId;
  return t(report.kind === "group" ? "report.scopeGroup" : "report.scopeThread", { name });
}

/**
 * Full-page Workplace Daily report view. It summarizes every private and group
 * chat of the day into one account-wide report and lists every report of the
 * account, split into all / overall / private-chat / group-chat tabs. Each
 * list row shows the report's first prose line as a one-line preview.
 */
export function WorkplaceReportView({
  serverId,
  accountId,
  client,
  resolveThreadName,
  onBack,
  onOpenChat,
  collectReportDigest,
}: WorkplaceReportViewProps) {
  const today = useMemo(() => localDay(new Date()), []);
  const scope = useMemo(() => ({ serverId, accountId, threadId: "" }), [serverId, accountId]);
  const all = useSyncExternalStore(reportStore.subscribe, reportStore.snapshot);
  const account = reportStore.forScope(all, scope);
  const [selected, setSelected] = useState<{ day: string; threadId: string } | null>(null);
  const [collecting, setCollecting] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);
  const [stats, setStats] = useState<{ chats: number; messages: number } | null>(null);
  const [tab, setTab] = useState<"every" | "all" | "direct" | "group">("every");

  useEffect(() => {
    void reportStore.load(client, scope);
  }, [client, scope]);

  const reports = account.reports;
  const tabReports = tab === "every" ? reports : reports.filter((report) => report.kind === tab);
  const todayAll = reports.find((report) => report.day === today && (report.threadId ?? "") === "") ?? null;
  const generating = account.generating.includes(reportGenerationKey("", today));
  const busy = collecting || generating;
  const selectedReport = selected
    ? (reports.find((report) => report.day === selected.day && (report.threadId ?? "") === selected.threadId) ?? null)
    : null;

  const generateAll = async () => {
    if (busy) return;
    setCollecting(true);
    setActionError(null);
    setStats(null);
    try {
      const [start, end] = dayRange(today);
      const digest = await collectReportDigest(start, end);
      if (digest.messages.length === 0) {
        setActionError(t("report.noMessages"));
        return;
      }
      const timeZone = Intl.DateTimeFormat().resolvedOptions().timeZone;
      await reportStore.generate(client, scope, today, digest, timeZone);
      setStats({
        chats: new Set(digest.messages.map((message) => message.chatName)).size,
        messages: digest.messages.length,
      });
    } catch (err) {
      setActionError(err instanceof Error ? err.message : t("report.generateFailed"));
    } finally {
      setCollecting(false);
    }
  };

  return (
    <section className="workplace-report" aria-label={t("report.title")}>
      <div className="workplace-todo-header">
        <div className="workplace-todo-title-group">
          <IconButton size="sm" label={t("workplace.back")} onClick={onBack}>
            <ArrowLeft size={17} strokeWidth={1.8} />
          </IconButton>
          <span className="workplace-report-badge" aria-hidden="true">
            <Newspaper size={18} strokeWidth={1.9} />
          </span>
          <div>
            <h2>{t("report.title")}</h2>
            <p>{t("report.workplaceSubtitle")}</p>
          </div>
        </div>
        <IconButton size="sm" label={t("workplace.refresh")} onClick={() => void reportStore.load(client, scope, true)}>
          <RefreshCw size={16} strokeWidth={1.75} />
        </IconButton>
      </div>

      {selectedReport ? (
        <div className="workplace-report-detail">
          <div className="workplace-report-detail-head">
            <button type="button" className="report-link-btn" onClick={() => setSelected(null)}>
              ← {t("report.backToList")}
            </button>
            <span className="workplace-origin-tag">{reportScopeLabel(selectedReport, resolveThreadName)}</span>
            <span className="workplace-report-day">{selectedReport.day}</span>
            <span className="workplace-report-meta">
              {t("report.meta", { time: clockTime(selectedReport.updatedAt), count: selectedReport.generation })}
            </span>
            {selectedReport.threadId && (
              <button type="button" className="report-link-btn" onClick={() => onOpenChat(selectedReport.threadId)}>
                <MessageCircleMore size={12} strokeWidth={1.8} aria-hidden="true" />
                {t("report.openChat")}
              </button>
            )}
          </div>
          <article className="workplace-report-article">
            <ReportContent
              content={selectedReport.content}
              day={selectedReport.day}
              serverId={serverId}
              accountId={accountId}
              todoThreadId={selectedReport.threadId || WORKPLACE_TODO_THREAD_ID}
              client={client}
            />
          </article>
        </div>
      ) : (
        <>
          <div className="workplace-report-today">
            <div className="workplace-report-today-copy">
              <h3>{t("report.todayAllTitle")}</h3>
              <p className="workplace-report-meta">
                {todayAll
                  ? t("report.meta", { time: clockTime(todayAll.updatedAt), count: todayAll.generation })
                  : stats
                    ? t("report.stats", { chats: stats.chats, messages: stats.messages })
                    : t("report.todayAllHint")}
              </p>
            </div>
            <button type="button" className="workplace-todo-submit" onClick={() => void generateAll()} disabled={busy}>
              {busy ? (
                <Spinner size="sm" />
              ) : todayAll ? (
                <RefreshCw size={14} strokeWidth={1.8} aria-hidden="true" />
              ) : (
                <Sparkles size={14} strokeWidth={1.8} aria-hidden="true" />
              )}
              <span>
                {collecting
                  ? t("report.workplaceCollecting")
                  : generating
                    ? t("report.workplaceGenerating")
                    : todayAll
                      ? t("report.regenerateAll")
                      : t("report.generateAll")}
              </span>
            </button>
          </div>

          {actionError && (
            <div className="todo-inline-error" role="alert">
              <span>{actionError}</span>
            </div>
          )}

          <div className="workplace-report-list-head">
            <h3>{t("report.allReports")}</h3>
            <span className="workplace-report-count">{t("report.reportCount", { count: tabReports.length })}</span>
          </div>

          <div className="workplace-todo-filters" role="tablist" aria-label={t("report.tabsLabel")}>
            {(
              [
                ["every", t("report.everyTab")],
                ["all", t("report.allTab")],
                ["direct", t("report.directTab")],
                ["group", t("report.groupTab")],
              ] as const
            ).map(([id, label]) => (
              <button
                key={id}
                type="button"
                role="tab"
                aria-selected={tab === id}
                className={`workplace-filter-pill${tab === id ? " active" : ""}`}
                onClick={() => setTab(id)}
              >
                {label}
              </button>
            ))}
          </div>

          {account.status === "loading" && reports.length === 0 ? (
            <div className="workplace-empty" role="status">
              <Spinner size="md" />
              <p>{t("report.loading")}</p>
            </div>
          ) : account.status === "error" && reports.length === 0 ? (
            <div className="workplace-empty" role="alert">
              <span className="workplace-empty-icon" aria-hidden="true">
                <Newspaper size={22} strokeWidth={1.6} />
              </span>
              <h3>{t("report.loadFailed")}</h3>
              <p>{account.error || t("report.emptyHint")}</p>
              <button type="button" className="workplace-retry-btn" onClick={() => void reportStore.load(client, scope, true)}>
                <RefreshCw size={13} strokeWidth={1.8} aria-hidden="true" />
                <span>{t("report.retry")}</span>
              </button>
            </div>
          ) : reports.length === 0 ? (
            <div className="workplace-empty">
              <span className="workplace-empty-icon" aria-hidden="true">
                <Newspaper size={22} strokeWidth={1.6} />
              </span>
              <h3>{t("report.workplaceEmptyTitle")}</h3>
              <p>{t("report.workplaceEmptyHint")}</p>
            </div>
          ) : tabReports.length === 0 ? (
            <div className="workplace-empty">
              <span className="workplace-empty-icon" aria-hidden="true">
                <Newspaper size={22} strokeWidth={1.6} />
              </span>
              <h3>
                {tab === "every"
                  ? t("report.workplaceEmptyTitle")
                  : tab === "all"
                    ? t("report.emptyAll")
                    : tab === "direct"
                      ? t("report.emptyDirect")
                      : t("report.emptyGroup")}
              </h3>
              <p>
                {tab === "every"
                  ? t("report.workplaceEmptyHint")
                  : tab === "all"
                    ? t("report.allTabHint")
                    : t("report.tabHint")}
              </p>
            </div>
          ) : (
            <ul className="workplace-report-list">
              {tabReports.map((report) => (
                <li key={`${report.threadId}\n${report.day}`}>
                  <button
                    type="button"
                    className="workplace-report-row"
                    onClick={() => setSelected({ day: report.day, threadId: report.threadId ?? "" })}
                  >
                    <span className="workplace-report-row-icon" aria-hidden="true">
                      <Newspaper size={16} strokeWidth={1.7} />
                    </span>
                    <span className="workplace-report-row-body">
                      <span className="workplace-report-row-head">
                        <span className="workplace-report-row-title">{reportScopeLabel(report, resolveThreadName)}</span>
                        <span className="workplace-report-row-day">{report.day}</span>
                      </span>
                      <span className="workplace-report-row-preview">{reportPreview(report.content)}</span>
                    </span>
                    <ChevronRight size={16} strokeWidth={1.7} aria-hidden="true" className="workplace-report-row-arrow" />
                  </button>
                </li>
              ))}
            </ul>
          )}
        </>
      )}
    </section>
  );
}
