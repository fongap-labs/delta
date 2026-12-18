import { useEffect, useId, useState } from "react";
import {
  addMcpServer,
  connectMcp,
  deleteMcpServer,
  getMcpServers,
  getMcpTools,
  signoutMcp,
  patchMcpServer,
  reloadMcp,
  type McpServer,
} from "../api";
import { useI18n } from "@delta/i18n/I18nContext";
import { Button } from "./ui/Button";
import { LoadError, LoadingRows } from "./ViewStates";
import { EndpointMarkNote } from "./EndpointMarkNote";
import { Toggle } from "./Toggle";

const CARD = "rounded-xl2 border border-line bg-panel";

const EXAMPLE = `{
  "filesystem": {
    "command": "npx",
    "args": ["-y", "@modelcontextprotocol/server-filesystem", "/path/to/dir"],
    "enabled": true
  }
}`;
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
