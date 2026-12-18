import { useEffect, useState } from "react";
import { getSettings, type ModelSettings } from "../api";
import { ModelChecklist } from "./ModelChecklist";
import { CustomCreateForm, ProviderCards, ProviderForm, useProviderSetup } from "../providers/ProviderSetup";
import { Button } from "./ui/Button";
import { useI18n } from "@delta/i18n/I18nContext";


// Shared tab bodies for the Settings and Integrations pages (the old top-tab ManageModal was retired
// when Settings/Activity became full-page surfaces): ModelsTab → Settings ▸ Models; ConnectorsTab +
// McpTab → Integrations ▸ Connectors / MCP servers.
const SEC_H = "text-[11px] uppercase tracking-[0.05em] text-faint font-semibold";



// -- Configure Models tab (UX-021: the shared provider gallery + key form) ----
// Settings ▸ Models reuses onboarding §39's ProviderCards/ProviderForm so the two
// surfaces can't drift. Settings-only extras: per-card "used Nh ago", a "Remove
// key…" affordance, and the per-provider ModelChecklist / read-only model preview
// (form view). Model setup is unified at custom provider → fetch models → pick.
export function ModelsTab() {
  const { t } = useI18n();
  const [settings, setSettings] = useState<ModelSettings | null>(null);
  // Custom-provider create form collapse (gallery view): null = follow the default
  // (expanded while no custom provider exists yet, collapsed once one is saved).
  const [createToggle, setCreateToggle] = useState<boolean | null>(null);
  const refreshSettings = () => getSettings().then(setSettings).catch(() => setSettings(null));
  const ps = useProviderSetup({ onSaved: refreshSettings });
  useEffect(() => {
    refreshSettings();
  }, []);

  if (!settings) return <div className="text-[13px] text-muted">{t("common.loading")}</div>;

  const info = ps.info;
  const knownNames = ps.providers.map((p) => p.name);

  if (ps.sel === null && !ps.isCreating) {
    // "Your providers" first once any custom provider exists; the add-provider
    // entry sits below as a quiet one-line link (no large card, no always-on
    // copy). The form only appears when the user opts in.
    const hasCustom = ps.orderedCustom.length > 0;
    // Keep the create form expanded while a Fetch just returned models (the user is
    // still picking a default); otherwise hasCustom flips true the instant Fetch
    // registers the alias and the form auto-collapses, hiding the fetched-model chips
    // the user just saw. An explicit toggle (createToggle) still wins.
    const createOpen = createToggle ?? (!hasCustom || ps.fetchedModels.length > 0);
    return (
      <div>
        {/* Configured providers and the add-provider tile share one grid, so adding one reads as
            the same kind of thing as the providers already there — also when there are none yet. */}
        <div className="mb-4">
          {hasCustom && <div className={SEC_H + " mb-1.5"}>{t("providers.yourProviders")}</div>}
          <ProviderCards
            ps={ps}
            tp="set"
            gridClass="grid grid-cols-2 xl:grid-cols-3 gap-2.5"
            lastUsed
            customOnly
            onAdd={() => setCreateToggle(!createOpen)}
          />
        </div>
        {createOpen && (
          <div className="mt-3">
            <CustomCreateForm ps={ps} tp="set" inline />
          </div>
        )}
      </div>
    );
  }

  return (
    <div>
      <ProviderForm ps={ps} tp="set" />

      {ps.sel === "openai" && settings.source === "env" && (
        <p className="text-[12px] text-muted mt-3 leading-relaxed">
          {t("providers.envKeyNotePrefix")}
          <code>OPENAI_API_KEY</code>
          {t("providers.envKeyNoteSuffix")}
        </p>
      )}

      {ps.sel && info?.configured ? (
        <div className="mt-6">
          <div className="rounded-xl border border-line bg-panel p-4" data-testid="set-models-card">
            <div className="flex items-center justify-between gap-3 mb-1.5">
              {/* Section title — one tier above a field label, matching the
                  custom-provider card title (15px semibold). */}
              <div className="text-[15px] font-semibold leading-[22px]">{t("models.title")}</div>
              {info.custom && (
                <Button size="sm"
                  className="shrink-0"
                  onClick={() => void ps.fetchCustomModels()}
                  disabled={ps.isFetching}
                  data-testid="set-fetch"
                >
                  {ps.isFetching ? "…" : t("providers.refreshModels", undefined, "Refresh models")}
                </Button>
              )}
            </div>
            <p className="text-[12px] text-muted mb-2.5 leading-relaxed">
              {t("models.pickerNote")}
            </p>
            {ps.fetchMsg && (
              <p
                className={
                  "mb-2 text-[12px] " + (ps.fetchMsg.state === "ok" ? "text-ok" : "text-warn")
                }
                data-testid="set-fetch-msg"
              >
                {ps.fetchMsg.text}
              </p>
            )}
            <ModelChecklist
              provider={ps.sel}
              knownProviders={knownNames}
              suggested={info?.suggested_models || []}
              curated={settings.models}
              defaultModel={settings.model}
              labels={settings.model_labels}
              onChanged={(next) => setSettings((s) => (s ? { ...s, models: next.models, model: next.model } : s))}
              onRefresh={() => void ps.fetchCustomModels()}
              refreshing={ps.isFetching}
            />
          </div>
        </div>
      ) : (
        // Unconfigured providers still show their curated models as a read-only preview — what a
        // key unlocks is part of deciding to get one at all (owner ask, 2026-07-04).
        ps.sel &&
        (info?.suggested_models?.length || 0) > 0 && (
          <div className="mt-6" data-testid="model-preview">
            <div className={SEC_H + " mb-1.5"}>{t("models.includedModels")}</div>
            <p className="text-[12px] text-muted mb-2.5 leading-relaxed">
              {t("models.previewNote")}
            </p>
            <div className="space-y-1">
              {(info?.suggested_models || []).map((m) => {
                const full = ps.sel === "openai" ? m : `${ps.sel}:${m}`;
                return (
                  <div
                    key={m}
                    className="px-2.5 py-1.5 rounded-lg border border-line bg-bg text-[13px] text-muted"
                    title={full}
                  >
                    {settings.model_labels?.[full] || m}
                  </div>
                );
              })}
            </div>
          </div>
        )
      )}

      {/* Danger zone — always the LAST block on the page (spec: delete-provider
          must sit at the very bottom of the page), with an explicit two-step
          confirm instead of a bare red link that deletes on click. */}
      {ps.sel && !ps.isCreating && (info?.custom || ps.credentialed) && (
        <DangerZone
          label={info?.custom ? info.alias || info.name : info?.title || ""}
          custom={!!info?.custom}
          onConfirm={() => (info?.custom ? ps.removeCustom() : ps.removeKey())}
        />
      )}
    </div>
  );
}

/** Danger zone — delete-this-provider block with an inline two-step confirmation
    ("Remove FongAI? This provider's connection config and model settings will be
    removed. This action cannot be undone."). */
function DangerZone({
  label,
  custom,
  onConfirm,
}: {
  label: string;
  custom: boolean;
  onConfirm: () => Promise<void>;
}) {
  const { t } = useI18n();
  const [isArming, setArming] = useState(false);
  const [isBusy, setBusy] = useState(false);
  if (!isArming)
    return (
      <div className="mt-8 rounded-xl border border-line px-4 py-3" data-testid="set-danger-zone">
        <div className={SEC_H + " mb-2"}>{t("providers.dangerZone", undefined, "Danger zone")}</div>
        <div className="flex items-center justify-between gap-3">
          <span className="text-[13px] text-ink">
            {custom
              ? t("providers.deleteThisProvider", undefined, "Delete this provider")
              : t("providers.removeThisKey", undefined, "Remove the saved API key")}
          </span>
          <Button size="sm"
            variant="danger" className="shrink-0"
            onClick={() => setArming(true)}
            data-testid="set-danger-arm"
          >
            {custom
              ? t("providers.deleteBtn", undefined, "Delete")
              : t("providers.removeKeyBtn", undefined, "Remove")}
          </Button>
        </div>
      </div>
    );
  return (
    <div className="mt-8 rounded-xl border border-danger/50 bg-danger/5 px-4 py-3" data-testid="set-danger-confirm">
      <div className={SEC_H + " mb-2 !text-danger"}>{t("providers.dangerZone", undefined, "Danger zone")}</div>
      <p className="text-[13px] text-ink font-medium">
        {t("providers.deleteConfirmTitle", { name: label }, `Delete ${label}?`)}
      </p>
      <p className="text-[12px] text-muted mt-1 leading-relaxed">
        {t(
          "providers.deleteConfirmBody",
          undefined,
          "This provider's connection settings and model choices will be removed. This cannot be undone.",
        )}
      </p>
      <div className="flex gap-2 justify-end mt-3">
        <Button size="sm"  onClick={() => setArming(false)} data-testid="set-danger-cancel">
          {t("common.cancel", undefined, "Cancel")}
        </Button>
        <Button size="sm"
          variant="danger"
          disabled={isBusy}
          data-testid="set-danger-confirm-btn"
          onClick={async () => {
            setBusy(true);
            try {
              await onConfirm();
            } finally {
              setBusy(false);
              setArming(false);
            }
          }}
        >
          {custom
            ? t("providers.deleteBtn", undefined, "Delete")
            : t("providers.removeKeyBtn", undefined, "Remove")}
        </Button>
      </div>
    </div>
  );
}

// Curated OAuth quick-adds: remote MCP servers with browser sign-in (OAuth 2.1 + DCR) —
// no keys to paste, tokens stay in the local secret store. First: Granola.

// -- Connectors ---------------------------------------------------------------
// The Connectors tab body moved to connectors/ConnectorsSection.tsx (UX-DECISIONS
// §21: connected-first list + per-connector detail subpages). This file keeps the
// shared building blocks the detail pages reuse: ConnectSetup, ConnectorTools, and
// the two-way blocks (Allowlist/Unauthorized/ListeningSessions).

// Parked messages from senders not on the allow-list (§19). The gateway keeps what they said
// instead of dropping it, so first contact is one step: Allow & deliver replays the original
// message through the normal inbound path — no "message the bot again".
// With `teamId` (the Slack-workspaces page) only that workspace's parked messages show;
// resolving routes the allow to the right workspace server-side (the item carries its team).
