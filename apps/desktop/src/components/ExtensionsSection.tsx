import { useState } from "react";
import { useI18n } from "@delta/i18n/I18nContext";
import {
  configureExtension,
  getExtensions,
  installExtension,
  rollbackExtension,
  setExtensionEnabled,
  uninstallExtension,
  updateExtension,
} from "../api";
import { useAuthority } from "../features/authority/useAuthority";
import { Button } from "./ui/Button";

// The native extension lifecycle as a product surface. The Rust core owns the
// files and their state; this view only asks for actions and shows the answer.
export function ExtensionsSection() {
  const { t } = useI18n();
  const { rows, error, isLoading, refresh, act } = useAuthority(getExtensions);
  const [isConfirming, setConfirming] = useState<string | null>(null);
  const [isConfiguring, setConfiguring] = useState<string | null>(null);
  const [configDraft, setConfigDraft] = useState("");
  const [configError, setConfigError] = useState<string | null>(null);
  const [source, setSource] = useState("");
  const [payload, setPayload] = useState("");
  const [updating, setUpdating] = useState<string | null>(null);
  const [updatePayload, setUpdatePayload] = useState("");

  return (
    <section>
      <div className="flex items-baseline justify-between gap-3">
        <div>
          <h2 className="text-[15px] font-semibold text-ink">
            {t("settings.extensions.title", undefined, "Extensions")}
          </h2>
          <p className="text-[12.5px] text-muted mt-1">
            {t(
              "settings.extensions.sub",
              undefined,
              "Install, pause, roll back or remove native extensions.",
            )}
          </p>
        </div>
        <Button size="sm" onClick={() => void refresh()} disabled={isLoading}>
          {isLoading ? "…" : "↻"}
        </Button>
      </div>

      {error && (
        <div className="ds-card mt-3 text-[12.5px] text-danger" data-testid="extensions-error">
          {error}
        </div>
      )}

      <div className="mt-3 flex flex-col gap-2">
        {rows.length === 0 && !isLoading ? (
          <div className="text-[12.5px] text-faint" data-testid="extensions-empty">
            {t("extensions.empty", undefined, "No extensions installed.")}
          </div>
        ) : (
          rows.map((row) => (
            <div className="ds-card" data-testid="extension-row" key={row.source}>
              <div className="flex items-center gap-2 flex-wrap">
                <span className="text-[13px] font-medium text-ink">{row.source}</span>
                <span className="text-[11.5px] text-faint" data-testid="extension-state">
                  {row.state}
                </span>
                {typeof row.abi === "number" && (
                  <span className="text-[11.5px] text-faint">ABI {row.abi}</span>
                )}
                {typeof row.generation === "number" && row.generation > 0 && (
                  <span className="text-[11.5px] text-faint">v{row.generation}</span>
                )}
              </div>
              {(row.ui ?? []).map((panel, index) => (
                <div
                  className="mt-2 rounded-lg border border-line bg-bg px-3 py-2"
                  data-testid="extension-ui"
                  key={`${panel.slot}-${index}`}
                >
                  <div className="text-[12.5px] font-medium text-ink">{panel.title}</div>
                  {panel.content && (
                    <div className="mt-1 whitespace-pre-wrap text-[12px] text-muted">
                      {panel.content}
                    </div>
                  )}
                </div>
              ))}
              <div className="mt-2 flex items-center gap-2 flex-wrap">
                {row.state === "installed" || row.state === "disabled" ? (
                  <Button
                    size="sm"
                    onClick={() =>
                      void act(() => setExtensionEnabled(row.source, row.state === "disabled"))
                    }
                  >
                    {row.state === "disabled"
                      ? t("extensions.enable", undefined, "Enable")
                      : t("extensions.disable", undefined, "Disable")}
                  </Button>
                ) : null}
                {row.has_backup && (
                  <Button
                    size="sm"
                    onClick={() => void act(() => rollbackExtension(row.source))}
                  >
                    {t("extensions.rollback", undefined, "Roll back")}
                  </Button>
                )}
                {row.state !== "uninstalled" && (
                  <Button
                    size="sm"
                    onClick={() => {
                      if (updating === row.source) {
                        setUpdating(null);
                        return;
                      }
                      setUpdating(row.source);
                      setUpdatePayload("");
                    }}
                  >
                    {t("extensions.update", undefined, "Update")}
                  </Button>
                )}
                {row.state !== "uninstalled" && (
                  <Button
                    size="sm"
                    onClick={() => {
                      if (isConfiguring === row.source) {
                        setConfiguring(null);
                        return;
                      }
                      setConfiguring(row.source);
                      setConfigDraft(JSON.stringify(row.config ?? {}, null, 2));
                      setConfigError(null);
                    }}
                  >
                    {t("extensions.configure", undefined, "Configure")}
                  </Button>
                )}
                {isConfirming === row.source ? (
                  <>
                    <Button
                      size="sm"
                      onClick={() =>
                        void act(async () => {
                          await uninstallExtension(row.source);
                          setConfirming(null);
                        })
                      }
                    >
                      {t("extensions.uninstallConfirm", undefined, "Confirm uninstall")}
                    </Button>
                    <Button size="sm" onClick={() => setConfirming(null)}>
                      {t("common.cancel", undefined, "Cancel")}
                    </Button>
                  </>
                ) : (
                  <Button size="sm" onClick={() => setConfirming(row.source)}>
                    {t("extensions.uninstall", undefined, "Uninstall")}
                  </Button>
                )}
              </div>
              {updating === row.source && (
                <div className="mt-2 flex items-center gap-2 flex-wrap">
                  <input
                    className="rounded-lg border border-line bg-bg px-2.5 py-1.5 text-[12.5px] text-ink outline-none focus:border-primary flex-1 min-w-[240px]"
                    value={updatePayload}
                    onChange={(event) => setUpdatePayload(event.target.value)}
                    placeholder={t(
                      "extensions.updatePlaceholder",
                      undefined,
                      "absolute folder path of the new version",
                    )}
                    aria-label={t(
                      "extensions.updatePlaceholder",
                      undefined,
                      "absolute folder path of the new version",
                    )}
                  />
                  <Button
                    size="sm"
                    disabled={!updatePayload.trim()}
                    onClick={() =>
                      void act(async () => {
                        await updateExtension(row.source, updatePayload.trim());
                        setUpdating(null);
                        setUpdatePayload("");
                      })
                    }
                  >
                    {t("extensions.updateConfirm", undefined, "Update now")}
                  </Button>
                  <Button size="sm" onClick={() => setUpdating(null)}>
                    {t("common.cancel", undefined, "Cancel")}
                  </Button>
                </div>
              )}
              {isConfiguring === row.source && (
                <div className="mt-2">
                  <textarea
                    className="w-full min-h-[120px] rounded-lg border border-line bg-bg px-2.5 py-1.5 font-mono text-[11.5px] text-ink outline-none focus:border-primary"
                    value={configDraft}
                    onChange={(event) => setConfigDraft(event.target.value)}
                    aria-label={t(
                      "extensions.configPlaceholder",
                      undefined,
                      "configuration JSON",
                    )}
                  />
                  {configError && (
                    <div
                      className="mt-1 text-[11.5px] text-danger"
                      data-testid="extension-config-error"
                    >
                      {configError}
                    </div>
                  )}
                  <div className="mt-2 flex gap-2">
                    <Button
                      size="sm"
                      onClick={() => {
                        let parsed: unknown;
                        try {
                          parsed = JSON.parse(configDraft);
                        } catch {
                          setConfigError(
                            t(
                              "extensions.configObject",
                              undefined,
                              "Configuration must be a JSON object.",
                            ),
                          );
                          return;
                        }
                        if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
                          setConfigError(
                            t(
                              "extensions.configObject",
                              undefined,
                              "Configuration must be a JSON object.",
                            ),
                          );
                          return;
                        }
                        setConfigError(null);
                        void act(async () => {
                          await configureExtension(
                            row.source,
                            parsed as Record<string, unknown>,
                          );
                          setConfiguring(null);
                        });
                      }}
                    >
                      {t("common.save", undefined, "Save")}
                    </Button>
                    <Button
                      size="sm"
                      onClick={() => {
                        setConfiguring(null);
                        setConfigError(null);
                      }}
                    >
                      {t("common.cancel", undefined, "Cancel")}
                    </Button>
                  </div>
                </div>
              )}
            </div>
          ))
        )}
      </div>

      <div className="ds-card mt-4">
        <div className="text-[13px] font-semibold text-ink">
          {t("extensions.installTitle", undefined, "Install from a reviewed folder")}
        </div>
        <div className="mt-2 flex items-center gap-2 flex-wrap">
          <input
            className="rounded-lg border border-line bg-bg px-2.5 py-1.5 text-[12.5px] text-ink outline-none focus:border-primary"
            value={source}
            onChange={(event) => setSource(event.target.value)}
            placeholder={t("extensions.sourcePlaceholder", undefined, "source name")}
            aria-label={t("extensions.sourcePlaceholder", undefined, "source name")}
          />
          <input
            className="rounded-lg border border-line bg-bg px-2.5 py-1.5 text-[12.5px] text-ink outline-none focus:border-primary flex-1 min-w-[240px]"
            value={payload}
            onChange={(event) => setPayload(event.target.value)}
            placeholder={t(
              "extensions.payloadPlaceholder",
              undefined,
              "absolute folder path",
            )}
            aria-label={t(
              "extensions.payloadPlaceholder",
              undefined,
              "absolute folder path",
            )}
          />
          <Button
            size="sm"
            disabled={!source.trim() || !payload.trim()}
            onClick={() =>
              void act(async () => {
                await installExtension(source.trim(), payload.trim());
                setSource("");
                setPayload("");
              })
            }
          >
            {t("extensions.install", undefined, "Install")}
          </Button>
        </div>
      </div>
    </section>
  );
}
