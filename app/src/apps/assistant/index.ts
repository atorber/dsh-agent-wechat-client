import { Sparkles } from "lucide-react";
import { t } from "../../i18n.ts";
import { messageSummary } from "../../thread-preview.ts";
import type { AppDefinition } from "../types.ts";
import { AssistantPanel } from "./assistant-panel.tsx";
import { assistantStore } from "./assistant-store.ts";

export const assistantApp: AppDefinition = {
  id: "assistant",
  icon: Sparkles,
  label: () => t("sidePanel.apps.assistant.label"),
  description: (name) => t("sidePanel.apps.assistant.description", { name }),
  Panel: AssistantPanel,
  messageAction: {
    id: "ask-assistant",
    label: () => t("assistant.askAction"),
    canApply: (message) => !message.recall,
    async execute({ scope, message, senderName, openApp }) {
      const text = message.body?.trim() || messageSummary(message, null).text;
      assistantStore.stageQuote(scope, {
        messageId: message.id,
        ...(senderName ? { senderName } : {}),
        text,
      });
      openApp();
      return null;
    },
  },
};
