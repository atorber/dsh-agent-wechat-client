import { useEffect, useMemo, useState, useSyncExternalStore } from "react";
import { Newspaper, RefreshCw, Sparkles } from "lucide-react";
import { t } from "../../i18n.ts";
import { Spinner } from "../../primitives/spinner.tsx";
import { router } from "../../router.ts";
import type { AppPanelProps } from "../types.ts";
import { ReportContent } from "./report-content.tsx";
import { reportGenerationKey, reportStore } from "./report-store.ts";
import "./report-panel.css";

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

/** Right-side panel app that writes a daily summary of the open chat (private or group). */
export function ReportPanel({ scope, client, chatBridge, conversationTitle }: AppPanelProps) {
  const today = useMemo(() => localDay(new Date()), []);
  const all = useSyncExternalStore(reportStore.subscribe, reportStore.snapshot);
  const account = reportStore.forScope(all, scope);
  const { serverId, accountId, threadId } = scope;
  const [selectedDay, setSelectedDay] = useState(today);
  const [collecting, setCollecting] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);
  const [stats, setStats] = useState<{ chats: number; messages: number } | null>(null);

  useEffect(() => {
    void reportStore.load(client, { serverId, accountId, threadId });
  }, [client, serverId, accountId, threadId]);

  // Reports are kept per account; this panel only shows the ones of the open chat.
  const threadReports = account.reports.filter((report) => (report.threadId ?? "") === threadId);
  const todayReport = threadReports.find((report) => report.day === today) ?? null;
  const shownReport =
    selectedDay === today ? todayReport : (threadReports.find((report) => report.day === selectedDay) ?? null);
  const generating = account.generating.includes(reportGenerationKey(threadId, today));
  const busy = collecting || generating;
  const historyDays = threadReports.filter((report) => report.day !== today).map((report) => report.day);
  const error = actionError ?? account.error;
  const openWorkplace = () =>
    router.push({ name: "workplace-app", server: serverId, account: accountId, app: "report" });

  const generateReport = async () => {
    if (!chatBridge?.collectReportDigest) {
      setActionError(t("report.noBridge"));
      return;
    }
    if (busy) return;
    setCollecting(true);
    setActionError(null);
    setStats(null);
    try {
      const [year, month, date] = today.split("-").map(Number);
      const start = new Date(year!, month! - 1, date!).getTime();
      const end = new Date(year!, month! - 1, date! + 1).getTime();
      const digest = await chatBridge.collectReportDigest(start, end, { threadId });
      if (digest.messages.length === 0) {
        setActionError(t("report.noMessages"));
        return;
      }
      const timeZone = Intl.DateTimeFormat().resolvedOptions().timeZone;
      await reportStore.generate(client, scope, today, digest, timeZone, conversationTitle);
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

  const placeholder = (icon: React.ReactNode, title: string, hint: string, role?: "status" | "alert") => (
    <div className="side-panel-placeholder report-empty" role={role}>
      <span className="side-panel-placeholder-icon" aria-hidden="true">
        {icon}
      </span>
      <h3>{title}</h3>
      <p>{hint}</p>
    </div>
  );

  return (
    <div className="report-panel">
      <div className="report-head">
        <div className="report-head-main">
          <span className="report-title">{t("report.title")}</span>
          <span className="report-day">{today}</span>
        </div>
        {historyDays.length > 0 && (
          <select
            className="report-history"
            aria-label={t("report.historyLabel")}
            value={selectedDay}
            onChange={(event) => {
              setSelectedDay(event.target.value);
              setActionError(null);
            }}
          >
            <option value={today}>{t("report.todayOption")}</option>
            {historyDays.map((day) => (
              <option key={day} value={day}>
                {day}
              </option>
            ))}
          </select>
        )}
      </div>

      {selectedDay === today ? (
        <div className="report-controls">
          <button
            type="button"
            className="report-generate-btn"
            onClick={() => void generateReport()}
            disabled={busy || account.status === "error" && account.reports.length === 0}
          >
            {busy ? (
              <Spinner size="sm" />
            ) : todayReport ? (
              <RefreshCw size={14} strokeWidth={1.8} aria-hidden="true" />
            ) : (
              <Sparkles size={14} strokeWidth={1.8} aria-hidden="true" />
            )}
            <span>
              {collecting
                ? t("report.collecting")
                : generating
                  ? t("report.generating")
                  : todayReport
                    ? t("report.update")
                    : t("report.generate")}
            </span>
          </button>
          <span className="report-meta">
            {todayReport
              ? t("report.meta", { time: clockTime(todayReport.updatedAt), count: todayReport.generation })
              : stats
                ? t("report.stats", { chats: stats.chats, messages: stats.messages })
                : t(chatBridge?.isGroup ? "report.groupOnly" : "report.privateOnly")}
          </span>
        </div>
      ) : (
        <div className="report-controls">
          <span className="report-meta">{t("report.pastDay")}</span>
          <button type="button" className="report-link-btn" onClick={() => setSelectedDay(today)}>
            {t("report.backToToday")}
          </button>
        </div>
      )}

      {error && (
        <div className="report-error" role="alert">
          <span>{error}</span>
          {account.status === "error" && account.reports.length === 0 && (
            <button type="button" className="report-link-btn" onClick={() => void reportStore.load(client, scope, true)}>
              {t("report.retry")}
            </button>
          )}
        </div>
      )}

      <div className="report-body">
        {account.status === "loading" && account.reports.length === 0 ? (
          <div className="side-panel-placeholder report-empty" role="status">
            <Spinner size="md" />
            <p>{t("report.loading")}</p>
          </div>
        ) : shownReport ? (
          <article className="report-article">
            <ReportContent
              content={shownReport.content}
              day={shownReport.day}
              serverId={serverId}
              accountId={accountId}
              todoThreadId={threadId}
              client={client}
            />
          </article>
        ) : account.status === "error" && account.reports.length === 0 ? null : (
          placeholder(
            <Newspaper size={22} strokeWidth={1.6} />,
            t("report.emptyTitle"),
            t("report.emptyHint"),
          )
        )}
      </div>

      <p className="report-footnote">{t("report.footnote")}</p>
      <button type="button" className="report-link-btn report-open-all" onClick={openWorkplace}>
        {t("report.openWorkplace")}
      </button>
    </div>
  );
}
