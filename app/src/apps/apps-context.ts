import { createContext, useContext } from "react";
import type { AppsClient } from "./client.ts";
import type { AppId, AppScope } from "./types.ts";

export type AppsContextValue = {
  scope: AppScope | null;
  client: AppsClient;
  openApp: (appId: AppId) => void;
  resolveSenderName: (senderId: string) => string;
};

export const AppsContext = createContext<AppsContextValue | null>(null);

export const useApps = () => useContext(AppsContext);
