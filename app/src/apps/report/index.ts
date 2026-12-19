import { Newspaper } from "lucide-react";
import { t } from "../../i18n.ts";
import type { AppDefinition } from "../types.ts";
import { ReportPanel } from "./report-panel.tsx";

export const reportApp: AppDefinition = {
  id: "report",
  icon: Newspaper,
  label: () => t("sidePanel.apps.report.label"),
  description: (name) => t("sidePanel.apps.report.description", { name }),
  Panel: ReportPanel,
};
