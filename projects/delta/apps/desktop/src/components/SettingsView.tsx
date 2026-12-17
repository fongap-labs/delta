import { useEffect, useState } from "react";
import {
  getSettingsStrict,
  getTrustedWorkspaces,
  readSearchEngines,
  saveSearchEngines,
  probeSearchEngine,
  type SearchEngine,
  type SearchEngineEdit,
  setCompactionSettings,
  setContextBar,
  setOnboarded,
  setPdfSettings,
  setProxySettings,
  setScratchBase,
  setSessionsPeek,
  setWorkspaceTrusted,
  type CompactionSettings,
  type ModelSettings,
  type PdfSettings,
  type ProxyMode,
  type ProxySettings,
  type WorkspaceCommandTrust,
} from "../api";
import {
  getAutostart,
  getKeepAwake,
  isTauri,
  pickFolder,
  setAutostart,
  setKeepAwake,
} from "../tauri";
import { useThemePref } from "../theme";
import { LoadError } from "./ViewStates";
import { useI18n, type TranslationKey } from "@delta/i18n/I18nContext";
import type { Locale } from "@delta/i18n/types";
import { type IconName } from "./Icon";
import { PanelHead } from "./IntegrationsView";
import { PageLayout } from "./ui/PageLayout";
import { SegmentedControl } from "./ui/SegmentedControl";
import { FieldInput } from "./ui/FieldInput";
import { Button } from "./ui/Button";
import { useDialogPref } from "./ApprovalModal";
import { Toggle } from "./Toggle";
import { PrivacySection } from "./PrivacySection";
import { LibrarySection } from "./LibrarySection";
import { ModelsTab } from "./ManageTabs";
import { MemorySection } from "./MemorySection";
import { PicturesCard } from "./PicturesCard";
import { SkillsTab } from "./SkillsTab";
import { ManageSection, type ManageSurface } from "./ManageSection";
import { AboutSection } from "./settings/AboutSection";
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

const ZH_CN_LABEL = "简体中文";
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

// -- Appearance + app behaviour ------------------------------------------------
function AppearanceSection() {
  const [theme, setTheme] = useThemePref();
  const [isAutostart, setAuto] = useState(false);
  const [shouldKeepAwake, setKeep] = useState(false);
  const { locale, setLocale, t } = useI18n();
  const desktop = isTauri();

  useEffect(() => {
    if (isTauri()) {
      getAutostart().then((v) => setAuto(!!v));
      getKeepAwake().then((v) => setKeep(!!v));
    }
  }, []);

  const toggleAuto = async (isEnabled: boolean) => setAuto(!!(await setAutostart(isEnabled)));
  const toggleKeep = async (isEnabled: boolean) => setKeep(!!(await setKeepAwake(isEnabled)));
  const runSetupAgain = async () => {
    await setOnboarded(false);
    window.dispatchEvent(new CustomEvent("delta:open-onboarding"));
  };
  const langOptions: Locale[] = ["zh-CN", "en-US"];

  return (
    <section>
      <PanelHead title={t("settings.general.title")} sub={t("settings.general.sub")} />

      <div className={CARD + " p-4 mb-4"}>
        <div className={FIELD_LABEL}>{t("settings.general.theme")}</div>
        <SegmentedControl
          className="mt-2.5"
          label={t("common.appearance")}
          value={theme}
          onChange={setTheme}
          options={[
            { value: "light", label: t("common.light") },
            { value: "dark", label: t("common.dark") },
            { value: "auto", label: t("common.auto") },
          ]}
        />
        <div className={FIELD_HELP}>{t("settings.general.autoFollows")}</div>
      </div>

      <div className={CARD + " p-4 mb-4"}>
        <div className={FIELD_LABEL}>{t("settings.general.language")}</div>
        <SegmentedControl
          className="mt-2.5"
          label={t("settings.general.language")}
          value={locale}
          onChange={setLocale}
          options={langOptions.map((l) => ({
            value: l,
            label: l === "zh-CN" ? ZH_CN_LABEL : "English",
          }))}
        />
        <div className={FIELD_HELP}>{t("settings.general.languageSub")}</div>
      </div>

      <SidebarCard />

      <ContextBarCard />

      <FilesCard />

      <TrustedWorkspacesCard />

      {desktop && (
        <div className={CARD + " p-4"}>
          <div className={FIELD_LABEL + " mb-2.5"}>{t("settings.general.alwaysOn")}</div>
          <label className="flex items-start gap-3 py-2">
            <input type="checkbox" className="mt-0.5" checked={isAutostart} onChange={(e) => toggleAuto(e.target.checked)} />
            <span>
              <span className="block text-[13px] text-ink">{t("settings.general.startAtLogin")}</span>
              <span className="block text-[12px] text-muted">{t("settings.general.startAtLoginSub")}</span>
            </span>
          </label>
          <label className="flex items-start gap-3 py-2">
            <input type="checkbox" className="mt-0.5" checked={shouldKeepAwake} onChange={(e) => toggleKeep(e.target.checked)} />
            <span>
              <span className="block text-[13px] text-ink">{t("settings.general.keepAwake")}</span>
              <span className="block text-[12px] text-muted">{t("settings.general.keepAwakeSub")}</span>
            </span>
          </label>
        </div>
      )}

      {/* One card for the app-lifecycle actions (UX-021): the onboarding replay (§24 —
          every build, the browser dev shell runs the same first-run flow). */}
      <div className={CARD + " p-4 mt-4"}>
        <div className={FIELD_LABEL + " mb-2"}>{t("settings.general.setupUpdates")}</div>
        <div className="flex items-center gap-2">
          <Button className="shrink-0" onClick={runSetupAgain}>
            {t("settings.general.runSetupAgain")}
          </Button>
        </div>
        <div className={FIELD_HELP}>{t("settings.general.setupUpdatesHelp")}</div>
      </div>
    </section>
  );
}

function TrustedWorkspacesCard() {
  const { t } = useI18n();
  const [workspaces, setWorkspaces] = useState<WorkspaceCommandTrust[] | null>(null);
  // A failed read must not say "no trusted workspaces": it is a security list, so it says it could not load.
  const [hasFailed, setFailed] = useState(false);

  const refresh = () => {
    setFailed(false);
    return getTrustedWorkspaces()
      .then(setWorkspaces)
      .catch(() => setFailed(true));
  };

  useEffect(() => {
    refresh();
  }, []);

  const revoke = async (path: string) => {
    if (!window.confirm(t("settings.workspace.confirmRevoke", { path }))) return;
    await setWorkspaceTrusted(path, false);
    refresh();
  };

  return (
    <div className={CARD + " p-4 mb-4"} data-testid="trusted-workspaces-card">
      <div className={FIELD_LABEL}>{t("settings.workspace.title")}</div>
      <div className={FIELD_HELP}>{t("settings.workspace.help")}</div>
      {hasFailed && workspaces === null ? (
        <div className="mt-3">
          <LoadError what={t("state.what.trustedWorkspaces", undefined, "trusted workspaces")} onRetry={refresh} />
        </div>
      ) : workspaces === null ? (
        <div className="text-[12px] text-muted mt-3">{t("common.loading")}</div>
      ) : workspaces.length === 0 ? (
        <div className="text-[12px] text-muted mt-3">{t("settings.workspace.empty")}</div>
      ) : (
        <div className="mt-3 divide-y divide-line">
          {workspaces.map((workspace) => (
            <div key={workspace.workspace} className="py-2.5 flex items-start gap-3">
              <div className="min-w-0 flex-1">
                <div className="text-[12.5px] text-ink break-all">{workspace.workspace}</div>
                <div className="text-[11.5px] text-muted mt-0.5">
                  {workspace.requested_commands.length
                    ? t(
                        "settings.workspace.allowanceCount",
                        { n: workspace.requested_commands.length },
                        `${workspace.requested_commands.length} project command allowance${workspace.requested_commands.length === 1 ? "" : "s"}`,
                      )
                    : t("settings.workspace.noAllowances")}
                  {!workspace.exists ? t("settings.workspace.folderUnavailable") : ""}
                </div>
              </div>
              <Button variant="danger" size="sm" className="shrink-0"
                onClick={() => void revoke(workspace.workspace)}>
                {t("settings.workspace.revoke")}
              </Button>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

// Telemetry/Privacy card removed for this release (owner ask 2026-07-22); the
// setCloudTelemetry API stays for a future opt-out surface.

// -- Sidebar density -------------------------------------------------------------
// -- Token savings (PDF attachments; owner ask, 2026-07-17) ---------------------
// Attachments replay with EVERY turn, so a big PDF quietly multiplies token spend.
// This card is the attachment dial: attach thresholds + the fallback for models
// without native PDF support. (Long-history spend is handled by auto-compaction —
// the CompactionCard below, OPE-27.)
function TokenSavingsCard() {
  const { t } = useI18n();
  const [pdf, setPdf] = useState<PdfSettings | null>(null);
  // A failed read must not show the built-in limits as the saved ones (editing them would overwrite the real values).
  const [hasFailed, setFailed] = useState(false);

  const load = () => {
    setFailed(false);
    getSettingsStrict()
      .then((s) =>
        setPdf({
          pdf_fallback: s.pdf_fallback || "text",
          pdf_max_pages: s.pdf_max_pages || 20,
          pdf_max_mb: s.pdf_max_mb || 10,
        }),
      )
      .catch(() => setFailed(true));
  };
  useEffect(load, []);

  const save = async (patch: Partial<PdfSettings>) => {
    setPdf((p) => (p ? { ...p, ...patch } : p));
    await setPdfSettings(patch);
  };

  if (hasFailed && !pdf) return <LoadError what={t("state.what.settings", undefined, "these settings")} onRetry={load} />;
  if (!pdf) return null;
  return (
    <div className={CARD + " p-4 mb-4"} data-testid="token-savings-card">
      <div className={FIELD_LABEL}>{t("settings.pdf.title")}</div>
      <div className={FIELD_HELP}>{t("settings.pdf.help")}</div>

      <div className="mt-3 text-[13px] text-ink">{t("settings.pdf.fallbackLabel")}</div>
      <SegmentedControl
        className="mt-2"
        label={t("settings.pdf.fallbackAria")}
        testId="pdf-fallback"
        value={pdf.pdf_fallback}
        onChange={(value) => void save({ pdf_fallback: value })}
        options={[
          { value: "text", label: t("settings.pdf.extractText") },
          { value: "images", label: t("settings.pdf.sendImages") },
        ]}
      />
      <div className={FIELD_HELP}>{t("settings.pdf.help2")}</div>

      <div className="mt-3 flex items-center gap-5">
        <label className="flex items-center gap-2.5">
          <span className="text-[13px] text-ink">{t("settings.pdf.maxPages")}</span>
          <FieldInput
            type="number"
            min={1}
            max={100}
            value={pdf.pdf_max_pages}
            data-testid="pdf-max-pages"
            className="w-16"
            onChange={(e) => save({ pdf_max_pages: Math.max(1, Math.min(Number(e.target.value) || 20, 100)) })}
          />
        </label>
        <label className="flex items-center gap-2.5">
          <span className="text-[13px] text-ink">{t("settings.pdf.maxSize")}</span>
          <FieldInput
            type="number"
            min={1}
            max={10}
            value={pdf.pdf_max_mb}
            data-testid="pdf-max-mb"
            className="w-16"
            onChange={(e) => save({ pdf_max_mb: Math.max(1, Math.min(Number(e.target.value) || 10, 10)) })}
          />
          <span className="text-[12.5px] text-muted">MB</span>
        </label>
      </div>
      <div className={FIELD_HELP}>{t("settings.pdf.help3")}</div>
    </div>
  );
}

// -- Web search engines ---------------------------------------------------------------------
// Like a browser's search engine list: Google, Bing and DuckDuckGo work without a key; any of them
// (and Brave, Tavily) can take a key; the user can add engines of their own (an address with %s) and
// choose their order. Keys go to the credential store and are never read back: the card only knows
// that one exists.
interface Draft extends SearchEngine {
  /** Typed in this session; sent on save. */
  api_key?: string;
  cx?: string;
  clear_key?: boolean;
  /** Added in this session, not saved yet. */
  fresh?: boolean;
}

const toEdit = (d: Draft): SearchEngineEdit => ({
  ...(d.fresh ? {} : { id: d.id }),
  name: d.name,
  enabled: d.enabled,
  ...(d.builtin ? {} : { template: d.template, auth_header: d.auth_header }),
  ...(d.api_key ? { api_key: d.api_key } : {}),
  ...(d.cx ? { cx: d.cx } : {}),
  ...(d.clear_key ? { clear_key: true } : {}),
});

// Off by default: approvals stay in the conversation. On: the dialog (ApprovalModal) also takes
// every other approval, not only the outbound and connector ones.
function ApprovalDialogCard() {
  const { t } = useI18n();
  const [isOn, setOn] = useDialogPref();
  return (
    <div className={CARD + " p-4 flex items-start justify-between gap-4"}>
      <div className="min-w-0">
        <div className={FIELD_LABEL}>{t("settings.approvalDialog.title")}</div>
        <p className="text-[12.5px] text-muted mt-1">{t("settings.approvalDialog.sub")}</p>
      </div>
      <Toggle checked={isOn} onChange={setOn} title={t("settings.approvalDialog.title")} />
    </div>
  );
}

export function WebSearchCard() {
  const { t } = useI18n();
  const [drafts, setDrafts] = useState<Draft[] | null>(null);
  const [hasFailed, setFailed] = useState(false);
  const [isDirty, setDirty] = useState(false);
  const [open, setOpen] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [isBusy, setBusy] = useState(false);
  const [tests, setTests] = useState<Record<string, string>>({});
  const [isAdding, setAdding] = useState(false);
  const [form, setForm] = useState({ name: "", template: "", header: "", key: "" });

  const load = () => {
    setFailed(false);
    readSearchEngines()
      .then((engines) => {
        setDrafts(engines);
        setDirty(false);
      })
      .catch(() => setFailed(true));
  };
  useEffect(load, []);

  if (hasFailed && !drafts) return <LoadError what={t("settings.search.title")} onRetry={load} />;
  if (!drafts) return null;

  const change = (id: string, patch: Partial<Draft>) => {
    setDrafts((list) => list && list.map((d) => (d.id === id ? { ...d, ...patch } : d)));
    setDirty(true);
  };
  const move = (index: number, by: -1 | 1) => {
    setDrafts((list) => {
      if (!list || index + by < 0 || index + by >= list.length) return list;
      const next = [...list];
      [next[index], next[index + by]] = [next[index + by], next[index]];
      return next;
    });
    setDirty(true);
  };
  // The default is the first engine that is on. Setting one as default turns it on and moves it to the top.
  const makeDefault = (id: string) => {
    setDrafts((list) => {
      if (!list) return list;
      const chosen = list.find((d) => d.id === id);
      if (!chosen) return list;
      return [{ ...chosen, enabled: true }, ...list.filter((d) => d.id !== id)];
    });
    setDirty(true);
  };
  const remove = (id: string) => {
    setDrafts((list) => list && list.filter((d) => d.id !== id));
    setOpen(null);
    setDirty(true);
  };
  const addEngine = () => {
    const id = `new-${Date.now()}`;
    setDrafts((list) => [
      ...(list ?? []),
      {
        id, name: form.name.trim(), builtin: false, enabled: true, needs_key: false, accepts_key: true,
        has_key: false, has_cx: false, template: form.template.trim(), auth_header: form.header.trim(),
        ...(form.key.trim() ? { api_key: form.key.trim() } : {}), fresh: true,
      },
    ]);
    setForm({ name: "", template: "", header: "", key: "" });
    setAdding(false);
    setDirty(true);
  };
  const save = async () => {
    setBusy(true);
    setError(null);
    const result = await saveSearchEngines(drafts.map(toEdit)).catch(() => ({
      ok: false as const,
      error: t("settings.search.saveFailed"),
    }));
    setBusy(false);
    if (!result.ok || !result.engines) {
      setError(result.error || t("settings.search.saveFailed"));
      return;
    }
    setDrafts(result.engines);
    setDirty(false);
    setTests({});
  };
  const runTest = async (id: string) => {
    setTests((cur) => ({ ...cur, [id]: "…" }));
    const out: { ok: boolean; count?: number; first?: string; error?: string } = await probeSearchEngine(id).catch(
      () => ({ ok: false, error: "" }),
    );
    setTests((cur) => ({
      ...cur,
      [id]: out.ok
        ? t("settings.search.testOk", { n: out.count ?? 0, first: out.first ?? "" })
        : `${t("settings.search.testFailed")} ${out.error ?? ""}`.trim(),
    }));
  };
  const formOk = form.name.trim() !== "" && /^https?:\/\/.+/.test(form.template.trim()) && form.template.split("%s").length === 2;

  return (
    <div className={CARD + " p-4"} data-testid="web-search-card">
      <div className={FIELD_LABEL}>{t("settings.search.title")}</div>
      <div className={FIELD_HELP}>{t("settings.search.help")}</div>
      <ul className="mt-3 divide-y divide-line border border-line rounded-lg" data-testid="search-engines">
        {drafts.map((d, index) => {
          const isDefault = drafts.find((x) => x.enabled)?.id === d.id;
          const canBeDefault = !d.needs_key || d.has_key || !!d.api_key;
          const keyed = d.has_key && !d.clear_key;
          const status = d.needs_key && !keyed && !d.api_key ? t("settings.search.needsKey") : keyed || d.api_key ? t("settings.search.hasKey") : "";
          return (
            <li key={d.id} className="px-3 py-2" data-testid={`search-engine-${d.id}`}>
              <div className="flex items-center gap-2">
                <input
                  type="checkbox"
                  checked={d.enabled}
                  aria-label={d.name}
                  data-testid={`search-enabled-${d.id}`}
                  onChange={(e) => change(d.id, { enabled: e.target.checked })}
                />
                <span className="text-[13px] font-medium text-ink truncate">{d.name}</span>
                {isDefault && <span className="text-[11px] font-medium text-primary" data-testid={`search-default-${d.id}`}>{t("settings.search.default")}</span>}
                {!d.builtin && <span className="text-[11px] text-faint">{t("settings.search.custom")}</span>}
                {status && <span className="text-[11.5px] text-muted">{status}</span>}
                <span className="ml-auto flex flex-wrap items-center justify-end gap-1">
                  {!isDefault && canBeDefault && !d.fresh && (
                    <Button variant="ghost" size="sm" onClick={() => makeDefault(d.id)} data-testid={`search-makedefault-${d.id}`}>
                      {t("settings.search.makeDefault")}
                    </Button>
                  )}
                  <Button variant="ghost" size="sm" aria-label={`${t("settings.search.moveUp")}: ${d.name}`} disabled={index === 0} onClick={() => move(index, -1)} data-testid={`search-up-${d.id}`}>↑</Button>
                  <Button variant="ghost" size="sm" aria-label={`${t("settings.search.moveDown")}: ${d.name}`} disabled={index === drafts.length - 1} onClick={() => move(index, 1)} data-testid={`search-down-${d.id}`}>↓</Button>
                  <Button variant="ghost" size="sm" className="text-primary" aria-expanded={open === d.id}
                     aria-controls={open === d.id ? `search-editor-${d.id}` : undefined}
                     onClick={() => setOpen(open === d.id ? null : d.id)} data-testid={`search-edit-${d.id}`}>
                    {t("settings.search.edit")}
                  </Button>
                </span>
              </div>
              {open === d.id && (
                <div id={`search-editor-${d.id}`} className="mt-2 pl-6 space-y-2">
                  {!d.builtin && (
                    <>
                      <FieldInput className="flex-1 w-full" value={d.name} placeholder={t("settings.search.namePlaceholder")} onChange={(e) => change(d.id, { name: e.target.value })} />
                      <FieldInput className="flex-1 w-full" value={d.template} placeholder="https://example.com/search?q=%s" data-testid={`search-template-${d.id}`} onChange={(e) => change(d.id, { template: e.target.value })} />
                      <FieldInput className="flex-1 w-full" value={d.auth_header} placeholder={t("settings.search.headerPlaceholder")} onChange={(e) => change(d.id, { auth_header: e.target.value })} />
                    </>
                  )}
                  {d.accepts_key && (
                    <FieldInput
                      type="password" autoComplete="off" spellCheck={false} className="flex-1 w-full"
                      value={d.api_key ?? ""} data-testid={`search-key-${d.id}`}
                      placeholder={keyed ? t("settings.search.keySaved") : t("settings.search.keyPlaceholder")}
                      onChange={(e) => change(d.id, { api_key: e.target.value, clear_key: false })}
                    />
                  )}
                  {d.id === "google" && (
                    <FieldInput
                      className="flex-1 w-full" value={d.cx ?? ""} data-testid="search-cx-google"
                      placeholder={d.has_cx ? t("settings.search.keySaved") : t("settings.search.cxPlaceholder")}
                      onChange={(e) => change(d.id, { cx: e.target.value })}
                    />
                  )}
                  <div className="flex items-center gap-3 text-[12px]">
                    {keyed && <Button variant="danger" size="sm" onClick={() => change(d.id, { clear_key: true, api_key: "" })} data-testid={`search-clearkey-${d.id}`}>{t("settings.search.removeKey")}</Button>}
                    {!d.builtin && <Button variant="danger" size="sm" onClick={() => remove(d.id)} data-testid={`search-remove-${d.id}`}>{t("settings.search.removeEngine")}</Button>}
                    <Button variant="ghost" size="sm" className="text-primary" disabled={isDirty || d.fresh || (d.needs_key && !d.has_key)} title={isDirty ? t("settings.search.saveFirst") : undefined} onClick={() => runTest(d.id)} data-testid={`search-test-${d.id}`}>
                      {t("settings.search.test")}
                    </Button>
                    {tests[d.id] && <span className="text-muted" role="status" aria-live="polite" data-testid={`search-test-result-${d.id}`}>{tests[d.id]}</span>}
                  </div>
                </div>
              )}
            </li>
          );
        })}
      </ul>

      {isAdding ? (
        <div className="mt-3 space-y-2" data-testid="search-add-form">
          <FieldInput className="flex-1 w-full" value={form.name} placeholder={t("settings.search.namePlaceholder")} data-testid="search-add-name" onChange={(e) => setForm({ ...form, name: e.target.value })} />
          <FieldInput className="flex-1 w-full" value={form.template} placeholder="https://example.com/search?q=%s" data-testid="search-add-template" onChange={(e) => setForm({ ...form, template: e.target.value })} />
          <div className={FIELD_HELP}>{t("settings.search.addHelp")}</div>
          <FieldInput className="flex-1 w-full" value={form.header} placeholder={t("settings.search.headerPlaceholder")} onChange={(e) => setForm({ ...form, header: e.target.value })} />
          <FieldInput type="password" autoComplete="off" className="flex-1 w-full" value={form.key} placeholder={t("settings.search.keyOptional")} onChange={(e) => setForm({ ...form, key: e.target.value })} />
          <div className="flex gap-2">
            <Button variant="primary" className="shrink-0" disabled={!formOk} onClick={addEngine} data-testid="search-add-confirm">{t("settings.search.add")}</Button>
            <Button className="shrink-0" onClick={() => setAdding(false)}>{t("common.cancel", undefined, "Cancel")}</Button>
          </div>
        </div>
      ) : (
        <Button variant="ghost" size="sm" className="mt-3 text-primary" onClick={() => setAdding(true)} data-testid="search-add">
          + {t("settings.search.addEngine")}
        </Button>
      )}

      <div className="mt-3 flex items-center gap-3">
        <Button variant="primary" className="shrink-0" disabled={!isDirty || isBusy} onClick={save} data-testid="search-save">
          {t("common.save", undefined, "Save")}
        </Button>
        {error && (
          <span className="text-[12px] text-danger" role="alert" data-testid="search-error">
            {error}
          </span>
        )}
      </div>
    </div>
  );
}

// -- Context compaction (OPE-27) ------------------------------------------------
// Long sessions are summarized automatically when they approach the model's context
// limit, so work continues instead of hitting a raw provider error. Two spec'd
// overrides (trigger % + token cap) and the summarizer-model pin — nothing more.
function CompactionCard() {
  const { t } = useI18n();
  const [cfg, setCfg] = useState<CompactionSettings | null>(null);
  const [models, setModels] = useState<string[]>([]);
  const [labels, setLabels] = useState<Record<string, string>>({});
  // A failed read must not show the built-in thresholds as the saved ones.
  const [hasFailed, setFailed] = useState(false);

  const load = () => {
    setFailed(false);
    getSettingsStrict()
      .then((s) => {
        setCfg({
          compaction_threshold_pct: s.compaction_threshold_pct ?? 0.8,
          compaction_cap_tokens: s.compaction_cap_tokens ?? 250_000,
          context_budget_tokens: s.context_budget_tokens ?? 0,
          compaction_model: s.compaction_model ?? "",
        });
        setModels(s.models || []);
        setLabels(s.model_labels || {});
      })
      .catch(() => setFailed(true));
  };
  useEffect(load, []);

  const save = async (patch: Partial<CompactionSettings>) => {
    setCfg((p) => (p ? { ...p, ...patch } : p));
    await setCompactionSettings(patch);
  };

  if (hasFailed && !cfg) return <LoadError what={t("state.what.settings", undefined, "these settings")} onRetry={load} />;
  if (!cfg) return null;
  const modelLabel = (id: string) => labels[id]?.split(" · ")[0] || id;
  return (
    <div className={CARD + " p-4 mb-4"} data-testid="compaction-card">
      <div className={FIELD_LABEL}>{t("settings.compaction.title")}</div>
      <div className={FIELD_HELP}>{t("settings.compaction.help")}</div>

      <div className="mt-3 flex items-center gap-5 flex-wrap">
        <label className="flex items-center gap-2.5">
          <span className="text-[13px] text-ink">{t("settings.compaction.atLabel")}</span>
          <FieldInput
            type="number"
            min={10}
            max={95}
            value={Math.round(cfg.compaction_threshold_pct * 100)}
            data-testid="compaction-threshold"
            className="w-16"
            onChange={(e) =>
              save({
                compaction_threshold_pct:
                  Math.max(10, Math.min(Number(e.target.value) || 80, 95)) / 100,
              })
            }
          />
          <span className="text-[12.5px] text-muted">{t("settings.compaction.pctUnit")}</span>
        </label>
        <label className="flex items-center gap-2.5">
          <span className="text-[13px] text-ink">{t("settings.compaction.orAt")}</span>
          <FieldInput
            type="number"
            min={10_000}
            max={2_000_000}
            step={10_000}
            value={cfg.compaction_cap_tokens}
            data-testid="compaction-cap"
            className="w-28"
            onChange={(e) =>
              save({
                compaction_cap_tokens: Math.max(
                  10_000,
                  Math.min(Number(e.target.value) || 250_000, 2_000_000),
                ),
              })
            }
          />
          <span className="text-[12.5px] text-muted">{t("settings.compaction.tokenUnit")}</span>
        </label>
      </div>
      <div className={FIELD_HELP}>{t("settings.compaction.capHelp")}</div>

      <label className="mt-3 flex items-center gap-2.5">
        <span className="text-[13px] text-ink">{t("settings.compaction.budgetLabel")}</span>
        <FieldInput
          type="number"
          min={0}
          max={2_000_000}
          step={1024}
          value={cfg.context_budget_tokens}
          data-testid="context-budget"
          className="w-28"
          onChange={(e) => {
            const value = Math.floor(Number(e.target.value) || 0);
            save({ context_budget_tokens: value === 0 ? 0 : Math.max(8_192, Math.min(value, 2_000_000)) });
          }}
        />
        <span className="text-[12.5px] text-muted">{t("settings.compaction.budgetHelp")}</span>
      </label>

      <div className="mt-3 flex items-center gap-2.5">
        <span className="text-[13px] text-ink">{t("settings.compaction.modelLabel")}</span>
        <select
          value={cfg.compaction_model}
          data-testid="compaction-model"
          className="ds-field"
          onChange={(e) => save({ compaction_model: e.target.value })}
        >
          <option value="">{t("settings.compaction.sessionModel")}</option>
          {models.map((m) => (
            <option key={m} value={m}>
              {modelLabel(m)}
            </option>
          ))}
        </select>
      </div>
      <div className={FIELD_HELP}>{t("settings.compaction.modelHelp")}</div>
    </div>
  );
}

// -- Composer: context-window bar (owner ask 2026-07-30) ------------------------
// The chip's bar is context-window occupancy; the session total (unbounded) lives in
// the popover. Some people would rather not watch a meter at all, hence the toggle.
function ContextBarCard() {
  const { t } = useI18n();
  const [shown, setShown] = useState<boolean | null>(null);
  // A failed read must not show the switch as off (that would be a guess, and a click would save it).
  const [hasFailed, setFailed] = useState(false);

  const load = () => {
    setFailed(false);
    getSettingsStrict()
      .then((s) => setShown(s.context_bar === true))
      .catch(() => setFailed(true));
  };
  useEffect(load, []);

  const save = async (isShown: boolean) => {
    setShown(isShown);
    await setContextBar(isShown);
  };

  if (hasFailed && shown === null) return <LoadError what={t("state.what.settings", undefined, "these settings")} onRetry={load} />;
  if (shown === null) return null;
  return (
    <div className={CARD + " p-4 mb-4"} data-testid="context-bar-card">
      <div className={FIELD_LABEL}>{t("settings.composer.title")}</div>
      <label className="flex items-start gap-3 py-2">
        <input
          type="checkbox"
          className="mt-0.5"
          data-testid="context-bar-toggle"
          checked={shown}
          onChange={(e) => save(e.target.checked)}
        />
        <span>
          <span className="block text-[13px] text-ink">{t("settings.composer.showBar")}</span>
          <span className="block text-[12px] text-muted">{t("settings.composer.showBarHelp")}</span>
        </span>
      </label>
    </div>
  );
}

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

function SidebarCard() {
  const { t } = useI18n();
  const [peek, setPeek] = useState<number | null>(null);
  // A failed read must not show 5 as the saved count.
  const [hasFailed, setFailed] = useState(false);

  const load = () => {
    setFailed(false);
    getSettingsStrict()
      .then((s) => setPeek(s.sessions_peek || 5))
      .catch(() => setFailed(true));
  };
  useEffect(load, []);

  const save = async (n: number) => {
    const clamped = Math.max(1, Math.min(n || 5, 50));
    setPeek(clamped);
    await setSessionsPeek(clamped);
  };

  if (hasFailed && peek === null) return <LoadError what={t("state.what.settings", undefined, "these settings")} onRetry={load} />;
  if (peek === null) return null;
  return (
    <div className={CARD + " p-4 mb-4"}>
      <div className={FIELD_LABEL}>{t("settings.sidebar.title")}</div>
      <label className="flex items-center gap-3 mt-2.5">
        <span className="text-[13px] text-ink">{t("settings.sidebar.peekLabel")}</span>
        <FieldInput
          type="number"
          min={1}
          max={50}
          value={peek}
          className="w-16 text-[13px]"
          onChange={(e) => save(Number(e.target.value))}
        />
      </label>
      <div className={FIELD_HELP}>{t("settings.sidebar.peekHelp")}</div>
    </div>
  );
}

// -- Files (scratch location) — one card inside General (UX-021: a single option
// doesn't earn its own tab) -----------------------------------------------------
function FilesCard() {
  const { t } = useI18n();
  const [settings, setSettings] = useState<ModelSettings | null>(null);
  const [scratchDraft, setScratchDraft] = useState("");
  const [scratchMsg, setScratchMsg] = useState<string | null>(null);
  const desktop = isTauri();

  const [hasFailed, setFailed] = useState(false);

  const refresh = () => {
    setFailed(false);
    return getSettingsStrict()
      .then((s) => {
        setSettings(s);
        setScratchDraft((d) => d || s.scratch_base || "");
      })
      .catch(() => setFailed(true));
  };
  useEffect(() => {
    refresh();
  }, []);

  const saveScratch = async () => {
    setScratchMsg(null);
    const res = await setScratchBase(scratchDraft.trim());
    if (res.ok) {
      setScratchMsg(t("settings.files.savedMsg"));
      refresh();
    } else {
      setScratchMsg(res.error || t("settings.files.errorMsg"));
    }
  };
  const browseScratch = async () => {
    const picked = await pickFolder();
    if (picked) setScratchDraft(picked);
  };

  if (hasFailed && !settings) return <LoadError what={t("state.what.settings", undefined, "these settings")} onRetry={refresh} />;
  if (!settings) return null;

  return (
    <div className={CARD + " p-4 mb-4"}>
      <div className={FIELD_LABEL}>{t("settings.files.title")}</div>
        <div className="flex items-center gap-2 mt-2.5">
          <FieldInput
            className="flex-1"
            type="text"
            placeholder="~/delta"
            value={scratchDraft}
            spellCheck={false}
            autoComplete="off"
            onChange={(e) => setScratchDraft(e.target.value)}
            onKeyDown={(e) => e.key === "Enter" && saveScratch()}
          />
          {desktop && (
            <Button
              className="shrink-0 border-primary bg-selected text-primary hover:opacity-80"
              onClick={browseScratch}
              title={t("settings.files.pickFolderTitle")}
            >
              {t("settings.files.browse")}
            </Button>
          )}
          <Button variant="primary" className="shrink-0" onClick={saveScratch} disabled={!scratchDraft.trim()}>
            {t("common.save")}
          </Button>
        </div>
      <div className={FIELD_HELP}>{t("settings.files.help")}</div>
      {scratchMsg && <div className="text-[12.5px] text-muted mt-2.5">{scratchMsg}</div>}
    </div>
  );
}
