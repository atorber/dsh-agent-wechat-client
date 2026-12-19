import { ListTodo } from "lucide-react";
import { t } from "../../i18n.ts";
import { messageSummary } from "../../thread-preview.ts";
import type { AppDefinition } from "../types.ts";
import { TodoPanel } from "./todo-panel.tsx";
import { todoStore } from "./todo-store.ts";

export const todoApp: AppDefinition = {
  id: "todo",
  icon: ListTodo,
  label: () => t("sidePanel.apps.todos.label"),
  description: (name) => t("sidePanel.apps.todos.description", { name }),
  Panel: TodoPanel,
  messageAction: {
    id: "add-to-todo",
    label: () => t("todos.addAction"),
    canApply: (message) => !message.recall,
    async execute({ scope, message, senderName, client, openApp }) {
      const text = message.body?.trim() || messageSummary(message, null).text;
      const result = await todoStore.add(client, scope, text, {
        messageId: message.id,
        senderName,
      });
      openApp();
      return result.alreadyExists ? t("todos.alreadyAdded") : t("todos.added");
    },
  },
};
