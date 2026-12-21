import { useCallback, useEffect, useState } from "react";
import { useI18n } from "@delta/i18n/I18nContext";
import {
  getA2aAgents,
  registerA2aAgent,
  removeA2aAgent,
  setA2aAgentEnabled,
  type A2aRemoteAgent,
} from "../api";
import { Button } from "./ui/Button";

const FIELD =
  "rounded-lg border border-line bg-bg px-2.5 py-1.5 text-[12.5px] text-ink outline-none focus:border-primary";

// Remote A2A agents. The Rust authority owns the store and the token; this view
// collects values and shows the sanitized list (never the token).
export function A2aAgentsSection() {
  const { t } = useI18n();
  const [rows, setRows] = useState<A2aRemoteAgent[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [id, setId] = useState("");
  const [title, setTitle] = useState("");
  const [url, setUrl] = useState("");
  const [token, setToken] = useState("");

  const refresh = useCallback(async () => {
    try {
      setRows(await getA2aAgents());
      setError(null);
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : String(failure));
    }
  }, []);
  useEffect(() => {
    void refresh();
  }, [refresh]);

  const act = async (action: () => Promise<unknown>) => {
    try {
      await action();
      setError(null);
      await refresh();
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : String(failure));
    }
  };

  return (
    <div className="mt-5 border-t border-line pt-4" data-testid="a2a-agents">
      <div className="text-[13px] font-semibold">
        {t("settings.a2a.title", undefined, "Remote A2A agents")}
      </div>
      <p className="text-[12px] text-muted mb-2">
        {t(
          "settings.a2a.sub",
          undefined,
          "Agents Delta can delegate to over the A2A protocol. The token is stored owner-only and is never shown again.",
        )}
      </p>
      {rows.length === 0 && (
        <p className="text-[12px] text-faint">
          {t("settings.a2a.none", undefined, "No remote A2A agents.")}
        </p>
      )}
      {rows.map((row) => (
        <div
          key={row.id}
          className="flex items-center gap-2 py-1 text-[12.5px]"
          data-testid={"a2a-agent-" + row.id}
        >
          <span className="flex-1 min-w-0 truncate">
            {row.title} <span className="text-faint">{row.url}</span>
          </span>
          <Button
            size="sm"
            variant="ghost"
            onClick={() => void act(() => setA2aAgentEnabled(row.id, !row.enabled))}
          >
            {row.enabled ? t("common.enabled") : t("common.disabled")}
          </Button>
          <Button size="sm" variant="danger" onClick={() => void act(() => removeA2aAgent(row.id))}>
            {t("common.remove")}
          </Button>
        </div>
      ))}
      <div className="grid grid-cols-2 gap-2 mt-2">
        <input
          className={FIELD}
          aria-label={t("settings.a2a.id", undefined, "Agent id")}
          placeholder="id"
          value={id}
          onChange={(event) => setId(event.target.value)}
        />
        <input
          className={FIELD}
          aria-label={t("settings.a2a.agentTitle", undefined, "Title")}
          placeholder="title"
          value={title}
          onChange={(event) => setTitle(event.target.value)}
        />
        <input
          className={FIELD}
          aria-label={t("settings.a2a.url", undefined, "URL")}
          placeholder="https://agent.example.com"
          value={url}
          onChange={(event) => setUrl(event.target.value)}
        />
        <input
          className={FIELD}
          type="password"
          aria-label={t("settings.a2a.token", undefined, "Token")}
          placeholder="token"
          value={token}
          onChange={(event) => setToken(event.target.value)}
        />
      </div>
      <Button
        size="sm"
        className="mt-2"
        disabled={!id.trim() || !title.trim() || !url.trim() || !token.trim()}
        onClick={() =>
          void act(async () => {
            await registerA2aAgent(id, title, url, token);
            setId("");
            setTitle("");
            setUrl("");
            setToken("");
          })
        }
      >
        {t("settings.a2a.add", undefined, "Add A2A agent")}
      </Button>
      {error && (
        <p role="alert" className="text-[12px] text-danger mt-2">
          {error}
        </p>
      )}
    </div>
  );
}
