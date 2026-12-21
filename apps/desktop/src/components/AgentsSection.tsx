import { useCallback, useEffect, useState } from "react";
import { useI18n } from "@delta/i18n/I18nContext";
import {
  getAgents,
  registerAgent,
  rollbackAgent,
  setAgentEnabled,
  type ExternalAgent,
} from "../api";
import { Button } from "./ui/Button";
import { A2aAgentsSection } from "./A2aAgentsSection";

const CAPABILITIES = ["streaming", "cancel", "resume", "approvals", "tools", "budget"] as const;

const FIELD =
  "rounded-lg border border-line bg-bg px-2.5 py-1.5 text-[12.5px] text-ink outline-none focus:border-primary";

// External agent configuration. The Rust core owns the registry, its policy and
// the rollback point; this view only collects values and shows the answer.
export function AgentsSection() {
  const { t } = useI18n();
  const [rows, setRows] = useState<ExternalAgent[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [isLoading, setLoading] = useState(false);
  const [id, setId] = useState("");
  const [title, setTitle] = useState("");
  const [program, setProgram] = useState("");
  const [args, setArgs] = useState("");
  const [env, setEnv] = useState("");
  const [eventStream, setEventStream] = useState("stdout");
  const [capabilities, setCapabilities] = useState<Record<string, boolean>>({});

  const refresh = useCallback(async () => {
    setLoading(true);
    try {
      setRows(await getAgents());
      setError(null);
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : String(failure));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  const act = async (action: () => Promise<void>) => {
    try {
      await action();
      setError(null);
      await refresh();
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : String(failure));
    }
  };

  const register = () => {
    const envMap: Record<string, string> = {};
    for (const line of env
      .split("\n")
      .map((line) => line.trim())
      .filter(Boolean)) {
      const at = line.indexOf("=");
      if (at <= 0) {
        setError(
          t("agents.invalidEnv", { line }, `Invalid environment line: ${line}`),
        );
        return;
      }
      envMap[line.slice(0, at).trim()] = line.slice(at + 1);
    }
    setError(null);
    void act(async () => {
      await registerAgent({
        id: id.trim(),
        title: title.trim(),
        program: program.trim(),
        args: args
          .split("\n")
          .map((line) => line.trim())
          .filter(Boolean),
        env: envMap,
        capabilities,
        eventStream,
      });
      setId("");
      setTitle("");
      setProgram("");
      setArgs("");
      setEnv("");
      setCapabilities({});
    });
  };

  return (
    <section>
      <div className="flex items-baseline justify-between gap-3">
        <div>
          <h2 className="text-[15px] font-semibold text-ink">
            {t("settings.agents.title", undefined, "Agents")}
          </h2>
          <p className="text-[12.5px] text-muted mt-1">
            {t(
              "settings.agents.sub",
              undefined,
              "Register external agent commands, choose what they declare, and enable them only when you trust them.",
            )}
          </p>
        </div>
        <Button size="sm" onClick={() => void refresh()} disabled={isLoading}>
          {isLoading ? "…" : "↻"}
        </Button>
      </div>

      {error && (
        <div className="ds-card mt-3 text-[12.5px] text-danger" data-testid="agents-error">
          {error}
        </div>
      )}

      <div className="mt-3 flex flex-col gap-2">
        {rows.length === 0 && !isLoading ? (
          <div className="text-[12.5px] text-faint" data-testid="agents-empty">
            {t("agents.empty", undefined, "No external agents configured.")}
          </div>
        ) : (
          rows.map((row) => (
            <div className="ds-card" data-testid="agent-row" key={row.id}>
              <div className="flex items-center gap-2 flex-wrap">
                <span className="text-[13px] font-medium text-ink">{row.id}</span>
                <span className="text-[11.5px] text-faint">{row.descriptor?.title}</span>
                <span className="text-[11.5px] text-faint" data-testid="agent-state">
                  {row.state}
                </span>
                {typeof row.generation === "number" && row.generation > 0 && (
                  <span className="text-[11.5px] text-faint">v{row.generation}</span>
                )}
              </div>
              <div className="mt-1 font-mono text-[11.5px] text-muted break-all">
                {row.command?.program} {row.command?.args?.join(" ")}
              </div>
              {row.command?.env_keys?.length > 0 && (
                <div className="text-[11.5px] text-faint">
                  env: {row.command.env_keys.join(", ")}
                </div>
              )}
              <div className="mt-2 flex items-center gap-2 flex-wrap">
                <Button
                  size="sm"
                  onClick={() =>
                    void act(() => setAgentEnabled(row.id, row.state !== "enabled"))
                  }
                >
                  {row.state === "enabled"
                    ? t("agents.disable", undefined, "Disable")
                    : t("agents.enable", undefined, "Enable")}
                </Button>
                {row.has_backup && (
                  <Button size="sm" onClick={() => void act(() => rollbackAgent(row.id))}>
                    {t("agents.rollback", undefined, "Roll back")}
                  </Button>
                )}
              </div>
            </div>
          ))
        )}
      </div>

      <div className="ds-card mt-4">
        <div className="text-[13px] font-semibold text-ink">
          {t("agents.addTitle", undefined, "Add an external agent")}
        </div>
        <div className="mt-2 flex flex-col gap-2">
          <div className="flex items-center gap-2 flex-wrap">
            <input
              className={FIELD}
              value={id}
              onChange={(event) => setId(event.target.value)}
              placeholder={t("agents.idPlaceholder", undefined, "agent id")}
              aria-label={t("agents.idPlaceholder", undefined, "agent id")}
            />
            <input
              className={FIELD}
              value={title}
              onChange={(event) => setTitle(event.target.value)}
              placeholder={t("agents.titlePlaceholder", undefined, "display name")}
              aria-label={t("agents.titlePlaceholder", undefined, "display name")}
            />
            <input
              className={FIELD + " flex-1 min-w-[260px]"}
              value={program}
              onChange={(event) => setProgram(event.target.value)}
              placeholder={t(
                "agents.programPlaceholder",
                undefined,
                "absolute program path",
              )}
              aria-label={t(
                "agents.programPlaceholder",
                undefined,
                "absolute program path",
              )}
            />
          </div>
          <div className="flex items-start gap-2 flex-wrap">
            <textarea
              className={FIELD + " min-h-[64px] flex-1 min-w-[240px] font-mono"}
              value={args}
              onChange={(event) => setArgs(event.target.value)}
              placeholder={t("agents.argsPlaceholder", undefined, "one argument per line")}
              aria-label={t("agents.argsPlaceholder", undefined, "one argument per line")}
            />
            <textarea
              className={FIELD + " min-h-[64px] flex-1 min-w-[240px] font-mono"}
              value={env}
              onChange={(event) => setEnv(event.target.value)}
              placeholder={t("agents.envPlaceholder", undefined, "KEY=VALUE per line")}
              aria-label={t("agents.envPlaceholder", undefined, "KEY=VALUE per line")}
            />
          </div>
          <div className="flex items-center gap-2 flex-wrap text-[12px]">
            <span className="text-muted">
              {t("agents.eventStream", undefined, "Event stream")}
            </span>
            <select
              className={FIELD}
              value={eventStream}
              onChange={(event) => setEventStream(event.target.value)}
              aria-label={t("agents.eventStream", undefined, "Event stream")}
            >
              <option value="stdout">stdout</option>
              <option value="stderr">stderr</option>
            </select>
          </div>
          <div className="flex items-center gap-3 flex-wrap text-[12px]">
            <span className="text-muted">
              {t("agents.capabilities", undefined, "Capabilities it declares")}
            </span>
            {CAPABILITIES.map((capability) => (
              <label key={capability} className="flex items-center gap-1">
                <input
                  type="checkbox"
                  checked={!!capabilities[capability]}
                  onChange={(event) =>
                    setCapabilities((current) => ({
                      ...current,
                      [capability]: event.target.checked,
                    }))
                  }
                />
                {capability}
              </label>
            ))}
          </div>
          <div>
            <Button
              size="sm"
              disabled={!id.trim() || !title.trim() || !program.trim()}
              onClick={register}
            >
              {t("agents.add", undefined, "Add")}
            </Button>
          </div>
        </div>
      </div>
      <A2aAgentsSection />
    </section>
  );
}
