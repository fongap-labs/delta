import { useEffect, useState } from "react";
import { getSettingsStrict, setProxySettings, type ProxyMode, type ProxySettings } from "../api";
import { LoadError } from "./ViewStates";
import { useI18n, type TranslationKey } from "@delta/i18n/I18nContext";
import { type IconName } from "./Icon";
import { PanelHead } from "./IntegrationsView";
import { PageLayout } from "./ui/PageLayout";
import { FieldInput } from "./ui/FieldInput";
import { Button } from "./ui/Button";
import { PrivacySection } from "./PrivacySection";
import { LibrarySection } from "./LibrarySection";
import { ModelsTab } from "./ManageTabs";
import { MemorySection } from "./MemorySection";
import { PicturesCard } from "./PicturesCard";
import { SkillsTab } from "./SkillsTab";
import { ManageSection, type ManageSurface } from "./ManageSection";
import { AboutSection } from "./settings/AboutSection";
import { AppearanceSection } from "./settings/GeneralSection";
import {
  ApprovalDialogCard,
  CompactionCard,
  TokenSavingsCard,
  WebSearchCard,
} from "./settings/ModelsExtras";
import { VoiceInputSection } from "./settings/VoiceInputSection";
import { CARD } from "./settings/shared";

// Settings, restructured (Option 2) into a full-page surface that mirrors IntegrationsView's shell:
// a left sub-nav (Appearance · Files · Models · Skills) + centered panel, replacing the old
// top-tab ManageModal. Local/app concerns live here; anything external (Connectors, Messaging, MCP,
// Activity) stays under Integrations. Appearance + Files are re-skinned to the mock's Tailwind idiom;
// Models + Skills host the existing tab components inside the page shell.
// "appearance" is the General tab's stable key — callers deep-link with it, so the
// rename (UX-021) changed only the label. "files" folded into General as a card.
type SetTab =
  | "appearance"
  | "models"
  | "privacy"
  | "skills"
  | "library"
  | "manage"
  | "extensions"
  | "agents"
  | "experience"
  | "voice"
  | "memory"
  | "about";

const FIELD_LABEL = "text-[12.5px] font-medium text-ink";
const FIELD_HELP = "text-[12px] text-muted mt-1.5 leading-relaxed";

const SET_TABS: {
  key: SetTab;
  labelKey: TranslationKey;
  icon: IconName;
}[] = [
  { key: "appearance", labelKey: "settings.general.title", icon: "sliders" },
  { key: "models", labelKey: "settings.models.title", icon: "code" },
  { key: "privacy", labelKey: "settings.privacy.title", icon: "shield" },
  { key: "skills", labelKey: "settings.skills.title", icon: "book" },
  { key: "library", labelKey: "settings.library.title", icon: "folder" },
  { key: "manage", labelKey: "settings.manage.title", icon: "plug" },
  { key: "voice", labelKey: "settings.voice.title", icon: "mic" },
  { key: "memory", labelKey: "settings.memory.title", icon: "archive" },
  { key: "about", labelKey: "settings.about.title", icon: "logo" },
];

// Deep-link aliases: these surfaces live inside the Manage tabs, but callers may
// still ask for them directly (the union keeps the old keys stable).
function manageSurfaceFor(tab: SetTab): ManageSurface | null {
  return tab === "extensions" || tab === "agents" || tab === "experience" ? tab : null;
}

export function SettingsView({
  initialTab,
  onCreateSkill,
}: {
  initialTab?: SetTab;
  // Skills doorway (SKILLS-SPEC §5.2): start a new conversation with the description
  // prefilled — the worker builds the skill and proposes it via save_skill.
  onCreateSkill?: (description: string) => void;
}) {
  const { t } = useI18n();
  const wanted = initialTab || "appearance";
  const [tab, setTab] = useState<SetTab>(manageSurfaceFor(wanted) ? "manage" : wanted);
  const [manageSurface, setManageSurface] = useState<ManageSurface>(
    manageSurfaceFor(wanted) ?? "extensions",
  );

  // Deep-link sync: `initialTab` (settingsTab in App) can change while SettingsView is already
  // mounted (e.g. the composer's mic calls openSettings("voice") from inside another settings
  // tab). Without this, the inner tab would keep its old selection and the voice page would
  // appear to open and immediately vanish. Kept as an effect (not keying the component) so the
  // page never full-remounts — the window-flash fix.
  useEffect(() => {
    const surface = manageSurfaceFor(wanted);
    if (surface) {
      setManageSurface(surface);
      setTab("manage");
    } else {
      setTab(wanted);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [wanted]);

  return (
    <PageLayout
      title={t("settings.title")}
      icon="gear"
      tabs={SET_TABS.map((item) => ({ key: item.key, label: t(item.labelKey), icon: item.icon }))}
      active={tab}
      onChange={setTab}
    >
          {tab === "appearance" ? (
            <>
              <AppearanceSection />
              {/* Network and web search are general behaviour of the app (every outbound call follows
                  the network route; search is a general capability), so they sit beside the other
                  general settings, not under Models or Privacy. */}
              <div className="mt-6">
                <NetworkProxyCard />
              </div>
              <div className="mt-6">
                <WebSearchCard />
              </div>
              <div className="mt-6">
                <ApprovalDialogCard />
              </div>
            </>
          ) : tab === "models" ? (
            <section>
              <PanelHead
                title={t("settings.models.title")}
                sub={t("settings.models.sub")}
              />
              <ModelsTab />
              {/* Token savings is model-spend behavior, so it lives here (UX-021),
                  not under General. */}
              <div className="mt-6">
                <PicturesCard />
                <TokenSavingsCard />
                <CompactionCard />
              </div>
            </section>
          ) : tab === "privacy" ? (
            <section>
              <PanelHead title={t("settings.privacy.title")} sub={t("settings.privacy.sub")} />
              <PrivacySection />
            </section>
          ) : tab === "skills" ? (
            <SkillsTab onCreateSkill={onCreateSkill} />
          ) : tab === "library" ? (
            <section>
              <PanelHead title={t("settings.library.title")} sub={t("settings.library.sub")} />
              <LibrarySection />
            </section>
          ) : tab === "manage" ? (
            <ManageSection surface={manageSurface} onSurfaceChange={setManageSurface} />
          ) : tab === "voice" ? (
            <VoiceInputSection />
          ) : tab === "memory" ? (
            <MemorySection />
          ) : tab === "about" ? (
            <AboutSection />
          ) : null}
    </PageLayout>
  );
}


// Telemetry/Privacy card removed for this release (owner ask 2026-07-22); the
// setCloudTelemetry API stays for a future opt-out surface.

// -- Sidebar density -------------------------------------------------------------

// -- Composer: context-window bar (owner ask 2026-07-30) ------------------------
// The chip's bar is context-window occupancy; the session total (unbounded) lives in
// the popover. Some people would rather not watch a meter at all, hence the toggle.
// Which route outbound requests take. One setting for every door, because a network
// that needs a proxy needs it for the model call AND the web search that ran with it:
// half a turn proxied is the bug this replaces.
function NetworkProxyCard() {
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

