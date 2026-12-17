import { useEffect, useState } from "react";
import {
  getSettingsStrict,
  getTrustedWorkspaces,
  setContextBar,
  setOnboarded,
  setScratchBase,
  setSessionsPeek,
  setWorkspaceTrusted,
  type ModelSettings,
  type WorkspaceCommandTrust,
} from "../../api";
import {
  getAutostart,
  getKeepAwake,
  isTauri,
  pickFolder,
  setAutostart,
  setKeepAwake,
} from "../../tauri";
import { useThemePref } from "../../theme";
import { useI18n } from "@delta/i18n/I18nContext";
import type { Locale } from "@delta/i18n/types";
import { PanelHead } from "../IntegrationsView";
import { LoadError } from "../ViewStates";
import { SegmentedControl } from "../ui/SegmentedControl";
import { FieldInput } from "../ui/FieldInput";
import { Button } from "../ui/Button";
import { CARD } from "./shared";

const ZH_CN_LABEL = "????";
const FIELD_LABEL = "text-[12.5px] font-medium text-ink";
const FIELD_HELP = "text-[12px] text-muted mt-1.5 leading-relaxed";
// -- Appearance + app behaviour ------------------------------------------------
export function AppearanceSection() {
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

