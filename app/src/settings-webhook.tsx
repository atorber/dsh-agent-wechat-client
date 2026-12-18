import { useId } from "react";
import { t } from "./i18n.ts";
import { Switch } from "./primitives/switch.tsx";
import type { DesktopSettingsStore } from "./settings-desktop-store.ts";

/** Message webhook preferences shared by onboarding and the General settings tab. */
export function DesktopWebhookSettings({ store }: { store: DesktopSettingsStore }) {
  const helpId = useId();
  const { settings, busy, webhookUrl } = store;
  return (
    <form
      className="webhook-setting"
      onSubmit={(event) => {
        event.preventDefault();
        if (busy || !settings) return;
        store.saveWebhook();
      }}
    >
      <div className="setting">
        <span>
          {t("desktopUi.messageWebhook")}
          <small>{t("desktopUi.messageWebhookHelp")}</small>
          {settings?.webhookStatus ? <small role="status">{settings.webhookStatus}</small> : null}
        </span>
        <Switch
          label={t("desktopUi.messageWebhook")}
          checked={settings?.webhookEnabled ?? false}
          disabled={busy || !settings || (!settings.webhookEnabled && !webhookUrl.trim())}
          onChange={store.toggleWebhook}
        />
      </div>
      <label>
        {t("desktopUi.webhookUrl")}
        <input
          type="url"
          inputMode="url"
          autoComplete="off"
          spellCheck={false}
          placeholder="https://example.com/hooks/wechat"
          value={webhookUrl}
          disabled={busy || !settings}
          onChange={(event) => store.setWebhookUrl(event.target.value)}
          aria-describedby={helpId}
        />
      </label>
      <div className="webhook-setting-actions">
        <small id={helpId}>{t("desktopUi.webhookUrlHelp")}</small>
        <button type="submit" className="secondary" disabled={busy || !settings || webhookUrl.trim() === (settings.webhookUrl ?? "")}>
          {t("desktopUi.save")}
        </button>
      </div>
    </form>
  );
}
