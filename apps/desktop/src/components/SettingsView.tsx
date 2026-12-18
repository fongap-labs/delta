import { useEffect, useState } from "react";
import { useI18n, type TranslationKey } from "@delta/i18n/I18nContext";
import { type IconName } from "./Icon";
import { PanelHead } from "./IntegrationsView";
import { PageLayout } from "./ui/PageLayout";
import { PrivacySection } from "./PrivacySection";
import { LibrarySection } from "./LibrarySection";
import { ModelsTab } from "./ManageTabs";
import { MemorySection } from "./MemorySection";
import { PicturesCard } from "./PicturesCard";
import { SkillsTab } from "./SkillsTab";
import { ManageSection, type ManageSurface } from "./ManageSection";
import { AboutSection } from "./settings/AboutSection";
import { NetworkProxyCard } from "./settings/NetworkProxyCard";
import { AppearanceSection } from "./settings/GeneralSection";
import {
  ApprovalDialogCard,
  CompactionCard,
  TokenSavingsCard,
  WebSearchCard,
} from "./settings/ModelsExtras";
import { VoiceInputSection } from "./settings/VoiceInputSection";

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


