import { useEffect, useId, useState } from "react";
import {
  addMcpServer,
  connectMcp,
  deleteMcpServer,
  getMcpServers,
  getMcpTools,
  signoutMcp,
  getSettings,
  patchMcpServer,
  reloadMcp,
  type McpServer,
  type ModelSettings,
} from "../api";
import { ModelChecklist } from "./ModelChecklist";
import { CustomCreateForm, ProviderCards, ProviderForm, useProviderSetup } from "../providers/ProviderSetup";
import { EndpointMarkNote } from "./EndpointMarkNote";
import { Toggle } from "./Toggle";
import { Button } from "./ui/Button";
import { LoadError, LoadingRows } from "./ViewStates";
import { useI18n } from "@delta/i18n/I18nContext";


// Shared tab bodies for the Settings and Integrations pages (the old top-tab ManageModal was retired
// when Settings/Activity became full-page surfaces): ModelsTab → Settings ▸ Models; ConnectorsTab +
// McpTab → Integrations ▸ Connectors / MCP servers.
const SEC_H = "text-[11px] uppercase tracking-[0.05em] text-faint font-semibold";
const CARD = "rounded-xl2 border border-line bg-panel";


const EXAMPLE = `{
  "filesystem": {
    "command": "npx",
    "args": ["-y", "@modelcontextprotocol/server-filesystem", "/path/to/dir"],
    "enabled": true
  }
}`;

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
const MCP_PRESETS: { name: string; label: string; blurb: string; config: Record<string, any> }[] = [
  {
    name: "granola",
    label: "Granola",
    blurb: "connectors.mcpPresetGranola",
    config: { type: "http", url: "https://mcp.granola.ai/mcp", auth: "oauth" },
  },
];

export function McpTab() {
  const { t } = useI18n();
  const [servers, setServers] = useState<McpServer[]>([]);
  const [isAdding, setAdding] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // A failed read is not "no servers": it shows an error with a retry, and a later failed poll keeps the list.
  const [isLoading, setLoading] = useState(true);
  const [hasFailed, setFailed] = useState(false);
  const refresh = () =>
    getMcpServers()
      .then((list) => {
        setServers(list);
        setFailed(false);
      })
      .catch(() => setFailed(true))
      .finally(() => setLoading(false));
  useEffect(() => {
    refresh();
  }, []);

  // While a browser sign-in is in flight, poll so the row flips to connected (or
  // surfaces the error) without the user having to touch anything.
  const authorizing = servers.some((s) => s.status === "authorizing");
  useEffect(() => {
    if (!authorizing) return;
    const timer = window.setInterval(refresh, 2000);
    return () => window.clearInterval(timer);
  }, [authorizing]);

  // Every change takes effect at once: the runtime reloads its servers, then the list is read again.
  const applyChange = async () => {
    await reloadMcp().catch(() => undefined);
    refresh();
  };
  const toggle = async (s: McpServer) => {
    await patchMcpServer(s.name, { enabled: !s.enabled });
    applyChange();
  };
  const remove = async (s: McpServer) => {
    await deleteMcpServer(s.name);
    applyChange();
  };

  return (
    <div className="space-y-3">
      <p className="text-[12.5px] text-muted leading-relaxed">{t("connectors.mcpPermissionGated")}</p>

      {servers.length === 0 && hasFailed ? (
        <LoadError
          what={t("state.what.mcp", undefined, "MCP servers")}
          onRetry={() => {
            setLoading(true);
            refresh();
          }}
        />
      ) : servers.length === 0 && isLoading ? (
        <LoadingRows count={2} />
      ) : servers.length === 0 && !isAdding ? (
        <div className={CARD + " p-4 text-[13px] text-muted"}>
          {t("connectors.noMcpServers")}
          <Button variant="ghost" size="sm" className="text-primary font-medium" onClick={() => setAdding(true)}>
            {t("connectors.addCustomServer")}
          </Button>
        </div>
      ) : (
        <div className="space-y-2">
          {servers.map((s) => (
            <McpRow
              key={s.name}
              server={s}
              onToggle={() => toggle(s)}
              onRemove={() => remove(s)}
              onRefresh={applyChange}
            />
          ))}
        </div>
      )}

      {/* One-click OAuth presets not yet configured. */}
      {MCP_PRESETS.filter((p) => !servers.some((s) => s.name === p.name)).map((p) => (
        <div key={p.name} className={CARD + " p-3.5 flex items-center gap-3"} data-testid={`mcp-preset-${p.name}`}>
          <div className="flex-1 min-w-0">
            <div className="text-[14px] font-medium">{p.label}</div>
            <div className="text-[11.5px] text-faint">{t(p.blurb)}</div>
          </div>
          <Button
            variant="primary" size="sm" className="shrink-0"
            onClick={async () => {
              await addMcpServer(p.name, p.config);
              await connectMcp(p.name); // opens the browser sign-in right away
              applyChange();
            }}
          >
            {t("connectors.connect")}
          </Button>
        </div>
      ))}

      {isAdding ? (
        <AddForm
          onCancel={() => {
            setAdding(false);
            setError(null);
          }}
          onError={setError}
          onAdded={() => {
            setAdding(false);
            setError(null);
            applyChange();
          }}
        />
      ) : servers.length > 0 ? (
        <Button variant="primary" size="sm" className="shrink-0" onClick={() => setAdding(true)}>
          {t("connectors.addServerPlus")}
        </Button>
      ) : null}
      {error && <div className="text-[12.5px] text-danger" role="alert">{error}</div>}
    </div>
  );
}

function McpRow({
  server,
  onToggle,
  onRemove,
  onRefresh,
}: {
  server: McpServer;
  onToggle: () => void;
  onRemove: () => void;
  onRefresh: () => void;
}) {
  const { t } = useI18n();
  const [tools, setTools] = useState<{ name: string; description: string }[] | null>(null);
  const [isBusy, setBusy] = useState(false);
  const [toolErr, setToolErr] = useState<string | null>(null);
  // The config editor: the server's own JSON, saved as a whole. The name is fixed here (it is the key).
  const [isEditing, setEditing] = useState(false);
  const [draft, setDraft] = useState("");
  const [editError, setEditError] = useState<string | null>(null);
  const toolsId = useId();
  const editorId = useId();

  const isOauth = server.auth === "oauth";
  const authorizing = server.status === "authorizing";
  const signIn = async () => {
    await connectMcp(server.name); // browser opens; the tab's poll flips the status
    onRefresh();
  };
  const signOut = async () => {
    await signoutMcp(server.name);
    onRefresh();
  };

  const openEditor = () => {
    setDraft(JSON.stringify(server.config, null, 2));
    setEditError(null);
    setEditing((open) => !open);
  };
  const saveEdit = async () => {
    let parsed: unknown;
    try {
      parsed = JSON.parse(draft);
    } catch (e: any) {
      setEditError(t("connectors.invalidJson", { message: e.message }));
      return;
    }
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      setEditError(t("connectors.invalidServerConfig"));
      return;
    }
    const res = (await addMcpServer(server.name, parsed as Record<string, any>)) as { ok?: boolean; error?: string } | undefined;
    if (res?.ok === false) {
      setEditError(res.error || t("connectors.invalidServerConfig"));
      return;
    }
    setEditing(false);
    onRefresh();
  };

  const loadTools = async () => {
    if (tools) {
      setTools(null);
      return;
    }
    setBusy(true);
    setToolErr(null);
    const res = await getMcpTools(server.name);
    setBusy(false);
    if (res.ok) setTools(res.tools);
    else setToolErr(res.error || t("connectors.failedToConnect"));
  };

  return (
    <div className={CARD + " p-3.5"}>
      <div className="flex items-center gap-3">
        <Toggle checked={server.enabled} onChange={onToggle} title={t("connectors.enableServer")} />
        <div className="flex-1 min-w-0">
          <div className="text-[14px] font-medium">{server.name}</div>
          <div className="text-[11.5px] text-faint">
            {server.transport} · {authorizing ? t("connectors.signingIn") : server.status.replace("_", " ")}
            {server.tool_count != null ? ` · ${t("connectors.nTools", { n: server.tool_count })}` : ""}
            {server.requires_approval ? ` · ${t("connectors.asks")}` : ""}
            {isOauth ? " · oauth" : ""}
          </div>
        </div>
        {isOauth &&
          (server.status === "needs_auth" ? (
            <Button variant="primary" size="sm" className="shrink-0" onClick={signIn} data-testid={`mcp-signin-${server.name}`}>
              {t("common.signIn")}
            </Button>
          ) : authorizing ? (
            <span className="text-[12px] text-muted shrink-0">{t("connectors.waitingForBrowser")}</span>
          ) : server.status === "connected" ? (
            <Button
              variant="ghost" size="sm" className="shrink-0"
              onClick={signOut}
              data-testid={`mcp-signout-${server.name}`}
            >
              {t("common.signOut")}
            </Button>
          ) : null)}
        <Button
          variant="ghost" size="sm" className="shrink-0"
          onClick={loadTools}
          disabled={isBusy}
          aria-busy={isBusy}
          aria-expanded={tools !== null}
          aria-controls={tools !== null ? toolsId : undefined}
          aria-label={t("connectors.tools")}
          data-testid={`mcp-tools-${server.name}`}
        >
          {isBusy ? "…" : tools ? t("connectors.hideTools") : t("connectors.tools")}
        </Button>
        <Button
          variant="ghost" size="sm" className="shrink-0"
          onClick={openEditor}
          aria-expanded={isEditing}
          aria-controls={isEditing ? editorId : undefined}
          data-testid={`mcp-edit-${server.name}`}
        >
          {t("connectors.editServer")}
        </Button>
        <Button variant="danger" size="sm" className="shrink-0" onClick={onRemove}>
          {t("common.remove")}
        </Button>
      </div>
      {typeof server.config.url === "string" && <EndpointMarkNote url={server.config.url} />}
      {server.last_error && server.status !== "connected" && (
        <div className="text-[12.5px] text-danger mt-1.5">{server.last_error}</div>
      )}
      {toolErr && <div className="text-[12.5px] text-danger mt-1.5" role="alert">{toolErr}</div>}
      {isEditing && (
        <div id={editorId} className="mt-2.5 pt-2.5 border-t border-line space-y-2" data-testid={`mcp-editor-${server.name}`}>
          <div className="text-[12.5px] text-muted">{t("connectors.editServerTitle")}</div>
          <textarea
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
            spellCheck={false}
            rows={10}
            aria-label={t("connectors.editServerTitle")}
            data-testid={`mcp-config-${server.name}`}
            className="ds-field w-full font-mono text-[12px] resize-y"
          />
          <div className="text-[11.5px] text-faint">{t("connectors.editServerHelp")}</div>
          {editError && <div className="text-[12.5px] text-danger" role="alert">{editError}</div>}
          <div className="flex items-center gap-3">
            <Button variant="primary" size="sm" className="shrink-0" onClick={saveEdit}>
              {t("common.save")}
            </Button>
            <Button variant="ghost" size="sm" onClick={() => setEditing(false)}>
              {t("common.cancel")}
            </Button>
          </div>
        </div>
      )}
      {tools && (
        <div id={toolsId} role="region" aria-label={t("connectors.tools")} className="mt-2.5 pt-2.5 border-t border-line flex flex-wrap gap-1.5">
          {tools.length === 0 && <div className="text-[12px] text-faint">{t("connectors.noTools")}</div>}
          {tools.map((tool) => (
            <span
              key={tool.name}
              title={tool.description}
              className="font-mono text-[11.5px] px-1.5 py-0.5 rounded-md bg-bg border border-line"
            >
              {tool.name}
            </span>
          ))}
        </div>
      )}
    </div>
  );
}

function AddForm({
  onCancel,
  onAdded,
  onError,
}: {
  onCancel: () => void;
  onAdded: () => void;
  onError: (e: string | null) => void;
}) {
  const { t } = useI18n();
  const [text, setText] = useState(EXAMPLE);

  const save = async () => {
    onError(null);
    let parsed: any;
    try {
      parsed = JSON.parse(text);
    } catch (e: any) {
      onError(t("connectors.invalidJson", { message: e.message }));
      return;
    }
    // Accept either {mcpServers:{...}}, {name:{...}}, or a single bare config.
    const map = parsed.mcpServers || parsed;
    const entries =
      map && typeof map === "object" && !map.command && !map.url
        ? Object.entries(map)
        : null;
    if (!entries || entries.length === 0) {
      onError(t("connectors.pasteServerJson"));
      return;
    }
    for (const [name, config] of entries) {
      await addMcpServer(name, config as Record<string, any>);
    }
    onAdded();
  };

  return (
    <div className="space-y-2">
      <div className="text-[12.5px] text-muted">{t("connectors.pasteMcpJson")}</div>
      <textarea
        value={text}
        onChange={(e) => setText(e.target.value)}
        spellCheck={false}
        rows={9}
        aria-label={t("connectors.pasteMcpJson")}
        data-testid="mcp-add-json"
        className="ds-field w-full font-mono text-[12px] resize-y"
      />
      <div className="flex items-center gap-3">
        <Button variant="primary" size="sm" className="shrink-0" onClick={save} data-testid="mcp-add-submit">
          {t("common.add")}
        </Button>
        <Button variant="ghost" size="sm" onClick={onCancel}>
          {t("common.cancel")}
        </Button>
      </div>
    </div>
  );
}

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
