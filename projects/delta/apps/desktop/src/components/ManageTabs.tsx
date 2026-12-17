import { useEffect, useState } from "react";
import {
  allowUser,
  connectConnector,
  connectMcpBacked,
  disallowUser,
  getSettings,
  getSubscriptions,
  resolveUnauthorized,
  unsubscribeChannel,
  updateConnectorTools,
  type Connector,
  type Subscription,
  type ModelSettings,
} from "../api";
import { ModelChecklist } from "./ModelChecklist";
import { CustomCreateForm, ProviderCards, ProviderForm, useProviderSetup } from "../providers/ProviderSetup";
import { Button } from "./ui/Button";
import { FieldInput } from "./ui/FieldInput";
import { IconButton } from "./ui/IconButton";
import { useI18n } from "@delta/i18n/I18nContext";

type T = (key: string, vars?: Record<string, string | number>) => string;

// "2h ago"-style label for the providers' Last-used line (null when never used).
function relTime(t: T, epoch?: number | null): string | null {
  if (!epoch) return null;
  const secs = Math.max(0, Math.floor(Date.now() / 1000 - epoch));
  if (secs < 90) return t("providers.justNow");
  const mins = Math.floor(secs / 60);
  if (mins < 60) return t("providers.minutesAgo", { n: mins });
  const hrs = Math.floor(mins / 60);
  if (hrs < 48) return t("providers.hoursAgo", { n: hrs });
  return t("providers.daysAgo", { n: Math.floor(hrs / 24) });
}

// Shared tab bodies for the Settings and Integrations pages (the old top-tab ManageModal was retired
// when Settings/Activity became full-page surfaces): ModelsTab → Settings ▸ Models; ConnectorsTab +
// McpTab → Integrations ▸ Connectors / MCP servers.
const SEC_H = "text-[11px] uppercase tracking-[0.05em] text-faint font-semibold";

/** Two-letter initials for a chip/avatar (first+last word, else first two chars). */
function initials(name: string): string {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return "?";
  if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
  return (parts[0][0] + parts[parts.length - 1][0]).toUpperCase();
}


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
export function UnauthorizedBlock({
  c,
  onChanged,
  teamId,
}: {
  c: Connector;
  onChanged: () => void;
  teamId?: string;
}) {
  const { t } = useI18n();
  const items = (c.unauthorized ?? []).filter(
    (m) => teamId === undefined || m.team_id === teamId,
  );
  if (items.length === 0) return null;
  const act = async (id: string, action: "dismiss" | "allow" | "allow_deliver") => {
    await resolveUnauthorized(c.name, id, action);
    onChanged();
  };
  return (
    <div
      className="border-t border-line px-3.5 py-3"
      data-testid={teamId ? `unauthorized-${c.name}-${teamId}` : `unauthorized-${c.name}`}
    >
      <div className={SEC_H + " mb-2"}>
        {t("connectors.parkedMessages", { n: items.length })}
      </div>
      <div className="space-y-2">
        {items.map((m) => (
          <div key={m.id} className="rounded-xl border border-line bg-bg p-2.5">
            <div className="flex items-center gap-2 text-[12px] text-muted">
              <span className="font-medium text-ink">{m.user_name || m.user_id}</span>
              <span>{t("connectors.inChannel", { name: m.chat_name || m.chat_id })}</span>
              <span className="ml-auto shrink-0">{relTime(t, m.ts) || ""}</span>
            </div>
            <div className="text-[12.5px] mt-1 break-words">{m.text}</div>
            <div className="flex items-center gap-1.5 mt-2">
              <Button size="sm"
                variant="primary" className="shrink-0"
                data-testid={`parked-allow-deliver-${m.id}`}
                title={t("connectors.allowDeliverTitle")}
                onClick={() => act(m.id, "allow_deliver")}
              >
                {t("connectors.allowDeliver")}
              </Button>
              <Button size="sm"
                className="shrink-0"
                data-testid={`parked-allow-${m.id}`}
                title={t("connectors.allowTitle")}
                onClick={() => act(m.id, "allow")}
              >
                {t("connectors.allowOnly")}
              </Button>
              <Button size="sm"
                variant="ghost"
                data-testid={`parked-dismiss-${m.id}`}
                title={t("connectors.dismissTitle")}
                onClick={() => act(m.id, "dismiss")}
              >
                {t("common.dismiss")}
              </Button>
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}

// Which sessions listen to this connector's channels — the per-connector cut of the global
// Channel-subscriptions table (Integrations ▸ Messaging routing). Subscribing happens from a
// session's Sources ▸ Channels panel; here the owner can see and revoke.
export function ListeningSessionsBlock({ c }: { c: Connector }) {
  const { t } = useI18n();
  const [subs, setSubs] = useState<Subscription[] | null>(null);
  const load = () => getSubscriptions().then(setSubs).catch(() => setSubs([]));
  useEffect(() => {
    load();
  }, [c.name]);
  const platformOf = (channel: string) =>
    channel.includes(":") ? channel.split(":")[0] : "slack";
  const mine = (subs ?? []).filter((s) => platformOf(s.channel) === c.name);
  return (
    <div className="border-t border-line px-3.5 py-3" data-testid={`listening-${c.name}`}>
      <div className={SEC_H + " mb-2"}>{t("connectors.sessionsListening", { name: c.title, n: mine.length })}</div>
      {mine.length === 0 ? (
        <div className="text-[12px] text-faint">
          {t("connectors.noneListeningYet")}
        </div>
      ) : (
        <div className="space-y-1.5">
          {mine.map((s) => (
            <div className="flex items-center gap-2 text-[12.5px]" key={s.session_id + s.channel}>
              <span className="min-w-0 truncate" title={s.session_id}>
                {s.session_title || t("nav.untitledTask", undefined, "New task")}
                {s.agent ? <span className="text-faint"> · {s.agent}</span> : null}
              </span>
              <span className="text-muted shrink-0" title={s.channel}>
                ← {s.channel_name ? `#${s.channel_name}` : s.channel}
              </span>
              <IconButton icon="x" iconSize={13} className="ml-auto shrink-0"
                label={`${t("connectors.unsubscribeSession")}: ${s.channel_name || s.channel}`}
                onClick={async () => {
                  await unsubscribeChannel(s.session_id, s.channel);
                  load();
                }} />
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

// Who may message this two-way bot. Recent senders surface here once they DM/mention the bot, so you
// can Allow them; allowed users are chips you can remove. (Was orphaned in the super-agent view.)
// With `teamId` (the Slack-workspaces page) the list is that WORKSPACE's — ids are
// workspace-scoped, so allow/remove target `slack:team:<id>` and recents filter to the team.
export function AllowlistBlock({
  c,
  onChanged,
  teamId,
  allowed,
  allowedNames,
}: {
  c: Connector;
  onChanged: () => void;
  teamId?: string;
  allowed?: string[];
  allowedNames?: Record<string, string | null>;
}) {
  const { t } = useI18n();
  const allowedUsers = allowed ?? c.allowed_users;
  const names = allowedNames ?? c.allowed_user_names;
  const recent = (c.recent ?? []).filter(
    (r) => teamId === undefined || r.team_id === teamId,
  );
  const unknownRecent = recent.filter((r) => !r.authorized);

  return (
    <div className="border-t border-line px-3.5 py-3 grid grid-cols-2 gap-5">
      <div>
        <div className={SEC_H + " mb-2"}>{t("connectors.allowedToMessage")}</div>
        <div className="flex flex-wrap gap-1.5">
          {allowedUsers.length === 0 && (
            <span className="text-[12px] text-faint">{t("connectors.nobodyYetAllow")}</span>
          )}
          {allowedUsers.map((u) => (
            <span
              key={u}
              className="inline-flex items-center gap-1.5 pl-2 pr-1 py-1 rounded-full bg-bg border border-line text-[12px]"
              title={`id ${u}`}
            >
              <span className="w-4 h-4 rounded-full bg-selected text-primary grid place-items-center text-[9px] font-bold">
                {initials(names?.[u] || u)}
              </span>
              {names?.[u] || u}
              <IconButton icon="x" iconSize={12} className="shrink-0"
                label={`${t("common.remove")}: ${names?.[u] || u}`}
                onClick={async () => {
                  await disallowUser(c.name, u, teamId);
                  onChanged();
                }} />
            </span>
          ))}
        </div>
      </div>
      <div>
        <div className={SEC_H + " mb-2"}>{t("connectors.recentSenders")}</div>
        {unknownRecent.length === 0 ? (
          <div className="text-[12px] text-faint">{t("connectors.noneYetRecent")}</div>
        ) : (
          <div className="space-y-1.5">
            {unknownRecent.map((r) => (
              <div className="flex items-center gap-2 text-[12.5px]" key={r.user_id}>
                <span className="w-5 h-5 rounded-full bg-bg border border-line grid place-items-center text-[9px] font-bold text-muted shrink-0">
                  {initials(r.user_name || "?")}
                </span>
                <span className="min-w-0 truncate" title={`id ${r.user_id}`}>
                  {r.user_name || t("common.unknown")} <span className="text-faint">· {r.chat_type}</span>
                </span>
                <Button size="sm"
                  variant="primary" className="ml-auto shrink-0"
                  onClick={async () => {
                    await allowUser(c.name, r.user_id, teamId);
                    onChanged();
                  }}
                >
                  {t("common.allow")}
                </Button>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}

export function ConnectorTools({ c, onChanged }: { c: Connector; onChanged: () => void }) {
  const { t } = useI18n();
  const toggle = async (toolName: string, isEnabled: boolean) => {
    await updateConnectorTools(c.name, { [toolName]: isEnabled });
    onChanged();
  };
  if (!c.tools?.length)
    return (
      <div className="border-t border-line px-3.5 py-3 text-[12.5px] text-muted">
        {t("connectors.noToolsForConnector")}
      </div>
    );
  return (
    <div className="border-t border-line px-3.5 py-3">
      <div className={SEC_H + " mb-2"}>{t("connectors.toolsExposed")}</div>
      <div className="space-y-1.5">
        {c.tools.map((tool) => (
          <label
            className="flex items-start gap-2.5 p-2 rounded-lg border border-line bg-bg"
            key={tool.name}
          >
            <input
              type="checkbox"
              className="mt-0.5 shrink-0"
              checked={tool.enabled}
              onChange={(e) => toggle(tool.name, e.target.checked)}
            />
            <span className="min-w-0">
              <span className="block text-[13px]">{tool.label}</span>
              <span className="block text-[11.5px] text-faint">
                {tool.name} · {tool.kind} · {t("connectors.asksApproval")}
              </span>
              <span className="block text-[11.5px] text-faint">{tool.description}</span>
            </span>
          </label>
        ))}
      </div>
    </div>
  );
}

// Exported: also hosted inside the SourcesDrawer's connect-in-context child panel, so a
// recommended connector can be connected without leaving the session (owner ask, 2026-07-03).
// Setup steps come from the runtime in English. A connector's own translation (connectors.<name>.instructions,
// one step per line) wins when the dictionary has one; the runtime's text is the fallback.
function localizedInstructions(c: Connector, t: (k: string, v?: Record<string, string | number>, f?: string) => string): string[] {
  return t("connectors." + c.name + ".instructions", undefined, c.instructions.join("\n")).split("\n");
}

export function ConnectSetup({
  c,
  onConnected,
  manualOnly = false,
}: {
  c: Connector;
  onConnected: () => void;
  // The add-modal's Manual pane: the one-click button lives on the sibling
  // pill, so don't render the managed block again here.
  manualOnly?: boolean;
}) {
  const { t } = useI18n();
  const [values, setValues] = useState<Record<string, string>>({});
  const [isBusy, setBusy] = useState(false);
  const [isWaiting, setWaiting] = useState(false); // MCP flow: browser is open
  const [error, setError] = useState<string | null>(null);

  const submit = async () => {
    setBusy(true);
    setError(null);
    const res = await connectConnector(c.name, values);
    setBusy(false);
    if (res.ok) onConnected();
    else setError(res.error || t("connectors.errorCouldNotConnect"));
  };

  const mcpOneClick = async () => {
    setError(null);
    const res = await connectMcpBacked(c.name);
    // Completion likewise arrives via the poll — the sidecar flips the connector
    // to connected once the local OAuth flow lands.
    if (res.ok) setWaiting(true);
    else setError(res.error || t("connectors.errorStartManaged"));
  };

  return (
    <div className="border-t border-line px-3.5 py-3 space-y-3">
      {c.mcp && !manualOnly && (
        /* MCP-backed one-click: local OAuth, no cloud account needed. */
        <div className="space-y-2" data-testid="mcp-connect">
          <Button size="sm" variant="primary" className="shrink-0" onClick={mcpOneClick} disabled={isWaiting}>
            {isWaiting
              ? t("connectors.checkBrowser")
              : t("connectors.connectWithOneClick", { name: c.title })}
          </Button>
          {c.fields.length > 0 && (
            <div className="text-[11.5px] text-faint">{t("connectors.orConnectManually")}</div>
          )}
        </div>
      )}
      {c.instructions.length > 0 && (
        <ol className="list-decimal pl-4 text-[12.5px] text-muted leading-relaxed space-y-1">
          {localizedInstructions(c, t).map((step, i) => (
            <li key={i}>{step}</li>
          ))}
        </ol>
      )}
      {c.fields.map((f) => (
        <label className="conn-field" key={f.key}>
          <span className="conn-field-label">
            {t("connectors.field." + f.key, undefined, f.label)}
            {!f.required && <em> ({t("common.optional")})</em>}
          </span>
          <FieldInput
            type={f.secret ? "password" : "text"}
            placeholder={f.placeholder}
            value={values[f.key] || ""}
            spellCheck={false}
            onChange={(e) => setValues({ ...values, [f.key]: e.target.value })}
          />
          {f.help && <span className="conn-field-help">{f.help}</span>}
        </label>
      ))}
      <div>
        <Button size="sm" variant="primary" className="shrink-0" onClick={submit} disabled={isBusy}>
          {isBusy ? t("connectors.validating") : t("connectors.connect")}
        </Button>
      </div>
      {error && <div className="text-[12.5px] text-danger" role="alert">{error}</div>}
    </div>
  );
}
