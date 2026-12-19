import { invoke } from "@tauri-apps/api/core";
import { desktop } from "../desktop.ts";
import { appsBridgeTarget } from "../apps-bridge.ts";

export type AppsServiceErrorCode = "bad_request" | "unauthorized" | "not_found" | "internal_error" | "unavailable" | "unknown";

export class AppsServiceError extends Error {
  readonly code: AppsServiceErrorCode;
  readonly status: number;

  constructor(code: AppsServiceErrorCode, status: number, message: string) {
    super(message);
    this.name = "AppsServiceError";
    this.code = code;
    this.status = status;
  }
}

type DesktopAppsResponse = {
  status: number;
  body: string;
};

type ErrorPayload = {
  error?: {
    code?: string;
    message?: string;
  };
};

type AppsEnv = {
  VITE_APPS_SERVICE_URL?: string;
  VITE_APPS_SERVICE_TOKEN?: string;
};

function readBrowserConfig(): { baseUrl: string; token?: string } {
  const env = (import.meta as ImportMeta & { env?: AppsEnv }).env;
  const baseUrl = (env?.VITE_APPS_SERVICE_URL?.trim() || "http://127.0.0.1:6180").replace(/\/+$/, "");
  const token = env?.VITE_APPS_SERVICE_TOKEN?.trim() || undefined;
  return { baseUrl, token };
}

function parseError(status: number, rawBody: string): AppsServiceError {
  try {
    const parsed = JSON.parse(rawBody) as ErrorPayload;
    const code = (parsed.error?.code as AppsServiceErrorCode | undefined) ?? "unknown";
    const message = parsed.error?.message || rawBody || `HTTP ${status}`;
    return new AppsServiceError(code, status, message);
  } catch {
    return new AppsServiceError("unknown", status, rawBody || `HTTP ${status}`);
  }
}

/**
 * Transport client for the standalone `apps-service` backend.
 * Routes through Tauri IPC inside the desktop app (preserving its strict CSP)
 * and direct HTTP fetch in browser mode. No `localStorage` fallback is used.
 */
export class AppsClient {
  async request<T>(method: "GET" | "POST" | "PATCH" | "DELETE", path: string, body?: unknown): Promise<T> {
    const serialized = body !== undefined ? JSON.stringify(body) : undefined;
    let status: number;
    let rawBody: string;

    if (desktop) {
      try {
        const res = await invoke<DesktopAppsResponse>("apps_service_request", {
          request: {
            method,
            path,
            body: serialized ?? null,
          },
        });
        status = res.status;
        rawBody = res.body;
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        throw new AppsServiceError("unavailable", 0, message);
      }
    } else {
      const bridge = appsBridgeTarget();
      const { baseUrl, token } = bridge ? { baseUrl: bridge.baseUrl, token: undefined } : readBrowserConfig();
      const headers: Record<string, string> = {};
      if (serialized !== undefined) headers["Content-Type"] = "application/json";
      if (token) headers.Authorization = `Bearer ${token}`;
      if (bridge) headers["X-Agent-Wechat-Apps-Nonce"] = bridge.nonce;
      let response: Response;
      try {
        response = await fetch(`${baseUrl}${path}`, {
          method,
          headers,
          body: serialized,
        });
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        throw new AppsServiceError("unavailable", 0, message);
      }
      status = response.status;
      rawBody = await response.text();
    }

    if (status < 200 || status >= 300) {
      throw parseError(status, rawBody);
    }
    if (!rawBody) {
      return undefined as T;
    }
    return JSON.parse(rawBody) as T;
  }
}

export const appsClient = new AppsClient();
