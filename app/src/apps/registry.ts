import { FileText, Link2, NotebookPen } from "lucide-react";
import { t } from "../i18n.ts";
import { assistantApp } from "./assistant/index.ts";
import { reportApp } from "./report/index.ts";
import { todoApp } from "./todo/index.ts";
import type { AppDefinition, AppId } from "./types.ts";

/**
 * Central registry for all right-side panel apps.
 * Add future apps here after creating `src/apps/<id>/index.ts`.
 */
export const APP_REGISTRY: readonly AppDefinition[] = [
  assistantApp,
  reportApp,
  todoApp,
  {
    id: "links",
    icon: Link2,
    label: () => t("sidePanel.apps.links.label"),
    description: (name) => t("sidePanel.apps.links.description", { name }),
  },
  {
    id: "files",
    icon: FileText,
    label: () => t("sidePanel.apps.files.label"),
    description: (name) => t("sidePanel.apps.files.description", { name }),
  },
  {
    id: "notes",
    icon: NotebookPen,
    label: () => t("sidePanel.apps.notes.label"),
    description: (name) => t("sidePanel.apps.notes.description", { name }),
  },
];

export function isAppId(value: string | null): value is AppId {
  return APP_REGISTRY.some((app) => app.id === value);
}

export function getApp(id: AppId | null): AppDefinition | undefined {
  return APP_REGISTRY.find((app) => app.id === id);
}
