import { useEffect, useState } from "react";
import { getSettingsStrict, setProxySettings, type ProxyMode, type ProxySettings } from "../../api";
import { useI18n } from "@delta/i18n/I18nContext";
import { LoadError } from "../ViewStates";
import { Button } from "../ui/Button";
import { FieldInput } from "../ui/FieldInput";
import { CARD } from "./shared";

const FIELD_LABEL = "text-[12.5px] font-medium text-ink";
const FIELD_HELP = "text-[12px] text-muted mt-1.5 leading-relaxed";
export function NetworkProxyCard() {
  const { t } = useI18n();
  const [settings, setSettings] = useState<ProxySettings | null>(null);
  const [draft, setDraft] = useState<ProxySettings | null>(null);
  const [error, setError] = useState("");
  const [isSaved, setSaved] = useState(false);
  const [hasFailed, setFailed] = useState(false);

  const load = () => {
    setFailed(false);
    getSettingsStrict()
      .then((s) => {
        const proxy: ProxySettings = {
          mode: s.proxy?.mode ?? "direct",
          http: s.proxy?.http ?? "",
          https: s.proxy?.https ?? "",
          no_proxy: s.proxy?.no_proxy ?? "",
          system_detected: s.proxy?.system_detected ?? null,
        };
        setSettings(proxy);
        setDraft(proxy);
      })
      .catch(() => setFailed(true));
  };
  useEffect(load, []);

  if (hasFailed && !settings) {
    return <LoadError what={t("state.what.settings", undefined, "these settings")} onRetry={load} />;
  }
  if (!draft) return null;

  const patch = (next: Partial<ProxySettings>) => {
    setDraft({ ...draft, ...next });
    setSaved(false);
  };

  // The mode change is saved immediately (it is the whole decision); the addresses
  // wait for Save so a half-typed host:port is never persisted.
  const chooseMode = async (mode: ProxyMode) => {
    patch({ mode });
    await persist({ mode });
  };

  const persist = async (fields: Partial<ProxySettings>) => {
    setError("");
    const out = await setProxySettings(fields).catch(() => null);
    if (!out || out.ok === false) {
      setError(t("settings.proxy.error"));
      return;
    }
    if (out.proxy) {
      setSettings(out.proxy);
      setDraft({ ...draft, ...out.proxy, ...fields });
    }
    setSaved(true);
  };

  const isManual = draft.mode === "manual";
  const detected = draft.system_detected;
  return (
    <div className={CARD + " p-4 mb-4"} data-testid="proxy-card">
      <div className={FIELD_LABEL}>{t("settings.proxy.title")}</div>
      <div className={FIELD_HELP}>{t("settings.proxy.help")}</div>
      <div role="radiogroup" className="flex flex-col gap-2 mt-3">
        {(["direct", "system", "manual"] as ProxyMode[]).map((mode) => (
          <label
            key={mode}
            data-testid={`proxy-mode-${mode}`}
            className={
              "flex items-start gap-2.5 rounded-lg border px-3 py-2.5 cursor-pointer " +
              (draft.mode === mode
                ? "border-primary bg-bg"
                : "border-line hover:border-line-strong")
            }
          >
            <input
              type="radio"
              name="proxy-mode"
              className="mt-1"
              checked={draft.mode === mode}
              onChange={() => chooseMode(mode)}
            />
            <span>
              <span className="block text-[13px] font-medium text-ink">
                {t(`settings.proxy.${mode}`)}
              </span>
              <span className="block text-[12px] text-muted mt-0.5">
                {t(`settings.proxy.${mode}Help`)}
              </span>
            </span>
          </label>
        ))}
      </div>

      {draft.mode === "system" && (
        <div className={FIELD_HELP} data-testid="proxy-detected">
          {detected
            ? t("settings.proxy.detected", { value: detected })
            : t("settings.proxy.detectedNone")}
        </div>
      )}

      {isManual && (
        <div className="flex flex-col gap-3 mt-4">
          <label className="block">
            <span className={FIELD_LABEL}>{t("settings.proxy.httpLabel")}</span>
            <FieldInput
              className="flex-1 mt-1.5 w-full"
              data-testid="proxy-http"
              value={draft.http}
              placeholder={t("settings.proxy.httpPlaceholder")}
              onChange={(e) => patch({ http: e.target.value })}
            />
          </label>
          <label className="block">
            <span className={FIELD_LABEL}>{t("settings.proxy.httpsLabel")}</span>
            <FieldInput
              className="flex-1 mt-1.5 w-full"
              data-testid="proxy-https"
              value={draft.https}
              placeholder={t("settings.proxy.httpsPlaceholder")}
              onChange={(e) => patch({ https: e.target.value })}
            />
          </label>
          <label className="block">
            <span className={FIELD_LABEL}>{t("settings.proxy.noProxyLabel")}</span>
            <FieldInput
              className="flex-1 mt-1.5 w-full"
              data-testid="proxy-no-proxy"
              value={draft.no_proxy}
              onChange={(e) => patch({ no_proxy: e.target.value })}
            />
            <span className={FIELD_HELP}>{t("settings.proxy.noProxyHelp")}</span>
          </label>
          <div className="flex items-center gap-3">
            <Button variant="primary" className="shrink-0" data-testid="proxy-save" onClick={() => persist(draft)}>
              {t("settings.proxy.save")}
            </Button>
            {isSaved && (
              <span className="text-[12px] text-muted">{t("settings.proxy.saved")}</span>
            )}
          </div>
        </div>
      )}

      {!isManual && (
        <div className={FIELD_HELP} data-testid="proxy-applies-next">
          {t("settings.proxy.appliesNext")}
        </div>
      )}
      {error && (
        <div className="text-[12px] text-danger mt-2" data-testid="proxy-error">
          {error}
        </div>
      )}
    </div>
  );
}
