/**
 * Parses the daily report's Markdown into the three sections its prompt asks
 * for: a one-line summary, the key points and possible todos. The stored
 * content stays Markdown so it remains readable anywhere; reports written by
 * the older prompt (今日总结 / 关键内容) map to the same sections.
 */

export type ReportSections = {
  summary: string;
  points: string[];
  todos: string[];
  /** Markdown of any part that is not one of the known sections. */
  extra: string;
};

type Section = "summary" | "points" | "todos" | "extra";

function sectionOf(title: string): Section {
  const heading = title.replace(/^[\d一二三四五六七八九十]+[.、)）]\s*/u, "").toLowerCase();
  if (/待办|todo|行动项|下一步/.test(heading)) return "todos";
  if (/重点|关键|要点|主要进展|进展/.test(heading)) return "points";
  if (/总结|摘要|概要|一句话/.test(heading)) return "summary";
  return "extra";
}

/** The text of one bullet line, without its list marker or task checkbox. */
function itemText(line: string): string {
  return line
    .trim()
    .replace(/^[-*+]\s+/, "")
    .replace(/^\d+[.)、]\s*/, "")
    .replace(/^\[[ xX]\]\s*/, "")
    .trim();
}

const EMPTY_TODO = /^(无|暂无|没有|none|n\/a|nothing)$/i;

export function parseReportSections(content: string): ReportSections {
  const out: ReportSections = { summary: "", points: [], todos: [], extra: "" };
  const summary: string[] = [];
  const extra: string[] = [];
  let section: Section | null = null;
  for (const raw of content.split(/\r?\n/)) {
    const heading = /^#{1,6}\s+(.+?)\s*$/.exec(raw);
    if (heading) {
      section = sectionOf(heading[1]!);
      if (section === "extra") extra.push(raw.trim());
      continue;
    }
    const line = raw.trim();
    if (!line) continue;
    if (section === "summary") {
      summary.push(line);
    } else if (section === "points") {
      const text = itemText(line);
      if (text) out.points.push(text);
    } else if (section === "todos") {
      const text = itemText(line);
      if (text && !EMPTY_TODO.test(text)) out.todos.push(text);
    } else {
      extra.push(raw.trimEnd());
    }
  }
  out.summary = summary.join(" ");
  out.extra = extra.join("\n").trim();
  return out;
}

/** Whether the report has at least one of the structured sections. */
export function hasReportSections(sections: ReportSections): boolean {
  return Boolean(sections.summary || sections.points.length > 0 || sections.todos.length > 0);
}

/**
 * A stable source id for a report-derived todo: the same candidate of the
 * same day is recognised as one item and is not added twice.
 */
export function reportTodoSourceId(day: string, text: string): string {
  let hash = 2166136261;
  for (let index = 0; index < text.length; index++) {
    hash ^= text.charCodeAt(index);
    hash = Math.imul(hash, 16777619);
  }
  return `report:${day}:${(hash >>> 0).toString(36)}`;
}
