import { useCallback, useEffect, useState } from "react";
import { useI18n } from "@delta/i18n/I18nContext";
import {
  evaluatePromotion,
  getPromotions,
  proposePromotion,
  promotePromotion,
  rejectPromotion,
  rollbackPromotion,
  type Promotion,
} from "../api";
import { Button } from "./ui/Button";

const FIELD =
  "rounded-lg border border-line bg-bg px-2.5 py-1.5 text-[12.5px] text-ink outline-none focus:border-primary";

// A reusable method earns its way in: propose, evaluate, then a user promotes or
// rejects it, and a promoted one can be rolled back. The Rust core owns every rule;
// this view only shows the state and sends the decision.
export function ExperienceSection() {
  const { t } = useI18n();
  const [rows, setRows] = useState<Promotion[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [title, setTitle] = useState("");
  const [content, setContent] = useState("");
  const [kind, setKind] = useState("method");
  const [sources, setSources] = useState("");
  const [successful, setSuccessful] = useState("2");
  const [failed, setFailed] = useState("0");
  const [artifacts, setArtifacts] = useState("1");

  const refresh = useCallback(async () => {
    try {
      setRows(await getPromotions());
      setError(null);
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : String(failure));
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

  const propose = () =>
    void act(async () => {
      await proposePromotion({
        kind,
        title: title.trim(),
        content: content.trim(),
        sourceRuns: sources
          .split(",")
          .map((source) => source.trim())
          .filter(Boolean),
        successfulRuns: Number(successful) || 0,
        failedRuns: Number(failed) || 0,
        validatedArtifacts: Number(artifacts) || 0,
      });
      setTitle("");
      setContent("");
      setSources("");
    });

  return (
    <section>
      <div className="flex items-baseline justify-between gap-3">
        <div>
          <h2 className="text-[15px] font-semibold text-ink">
            {t("settings.experience.title", undefined, "Experience")}
          </h2>
          <p className="text-[12.5px] text-muted mt-1">
            {t(
              "settings.experience.sub",
              undefined,
              "Methods distilled from runs stay inert until they are evaluated and you promote them.",
            )}
          </p>
        </div>
        <Button size="sm" onClick={() => void refresh()}>
          ↻
        </Button>
      </div>

      {error && (
        <div className="ds-card mt-3 text-[12.5px] text-danger" data-testid="experience-error">
          {error}
        </div>
      )}

      <div className="mt-3 flex flex-col gap-2">
        {rows.length === 0 ? (
          <div className="text-[12.5px] text-faint" data-testid="experience-empty">
            {t("experience.empty", undefined, "Nothing proposed yet.")}
          </div>
        ) : (
          rows.map((row) => (
            <div className="ds-card" data-testid="promotion-row" key={row.id}>
              <div className="flex items-center gap-2 flex-wrap">
                <span className="text-[13px] font-medium text-ink">{row.title}</span>
                <span className="text-[11.5px] text-faint" data-testid="promotion-state">
                  {row.state}
                </span>
                <span className="text-[11.5px] text-faint">{row.kind}</span>
                {row.version > 0 && (
                  <span className="text-[11.5px] text-faint">v{row.version}</span>
                )}
              </div>
              <div className="mt-1 text-[12px] text-muted whitespace-pre-wrap">
                {row.content}
              </div>
              {row.evaluation && (
                <div
                  className={
                    "mt-1 text-[11.5px] " +
                    (row.evaluation.eligible ? "text-ok" : "text-warn")
                  }
                  data-testid="promotion-evaluation"
                >
                  {row.evaluation.eligible
                    ? t("experience.eligible", undefined, "Eligible")
                    : t("experience.ineligible", undefined, "Not eligible")}
                  {row.evaluation.reasons.length > 0 &&
                    " — " + row.evaluation.reasons.join("; ")}
                </div>
              )}
              <div className="mt-2 flex items-center gap-2 flex-wrap">
                {row.state === "candidate" && (
                  <Button size="sm" onClick={() => void act(() => evaluatePromotion(row.id))}>
                    {t("experience.evaluate", undefined, "Evaluate")}
                  </Button>
                )}
                {row.state === "evaluated" && row.evaluation?.eligible && (
                  <Button size="sm" onClick={() => void act(() => promotePromotion(row.id))}>
                    {t("experience.promote", undefined, "Promote")}
                  </Button>
                )}
                {(row.state === "candidate" || row.state === "evaluated") && (
                  <Button size="sm" onClick={() => void act(() => rejectPromotion(row.id))}>
                    {t("experience.reject", undefined, "Reject")}
                  </Button>
                )}
                {row.state === "promoted" && (
                  <Button size="sm" onClick={() => void act(() => rollbackPromotion(row.id))}>
                    {t("experience.rollback", undefined, "Roll back")}
                  </Button>
                )}
              </div>
            </div>
          ))
        )}
      </div>

      <div className="ds-card mt-4">
        <div className="text-[13px] font-semibold text-ink">
          {t("experience.proposeTitle", undefined, "Propose a reusable method")}
        </div>
        <div className="mt-2 flex flex-col gap-2">
          <div className="flex items-center gap-2 flex-wrap">
            <input
              className={FIELD}
              value={title}
              onChange={(event) => setTitle(event.target.value)}
              placeholder={t("experience.title", undefined, "title")}
              aria-label={t("experience.title", undefined, "title")}
            />
            <select
              className={FIELD}
              value={kind}
              onChange={(event) => setKind(event.target.value)}
              aria-label={t("experience.kind", undefined, "kind")}
            >
              <option value="method">method</option>
              <option value="workflow">workflow</option>
              <option value="skill">skill</option>
            </select>
            <input
              className={FIELD + " flex-1 min-w-[200px]"}
              value={sources}
              onChange={(event) => setSources(event.target.value)}
              placeholder={t(
                "experience.sources",
                undefined,
                "source runs, comma separated",
              )}
              aria-label={t(
                "experience.sources",
                undefined,
                "source runs, comma separated",
              )}
            />
          </div>
          <textarea
            className={FIELD + " min-h-[64px]"}
            value={content}
            onChange={(event) => setContent(event.target.value)}
            placeholder={t("experience.content", undefined, "the method, in full")}
            aria-label={t("experience.content", undefined, "the method, in full")}
          />
          <div className="flex items-center gap-2 flex-wrap text-[12px]">
            <label className="flex items-center gap-1">
              {t("experience.successful", undefined, "successful runs")}
              <input
                className={FIELD + " w-[64px]"}
                type="number"
                min={0}
                value={successful}
                onChange={(event) => setSuccessful(event.target.value)}
              />
            </label>
            <label className="flex items-center gap-1">
              {t("experience.failed", undefined, "failed runs")}
              <input
                className={FIELD + " w-[64px]"}
                type="number"
                min={0}
                value={failed}
                onChange={(event) => setFailed(event.target.value)}
              />
            </label>
            <label className="flex items-center gap-1">
              {t("experience.artifacts", undefined, "validated artifacts")}
              <input
                className={FIELD + " w-[64px]"}
                type="number"
                min={0}
                value={artifacts}
                onChange={(event) => setArtifacts(event.target.value)}
              />
            </label>
          </div>
          <div>
            <Button
              size="sm"
              disabled={!title.trim() || !content.trim()}
              onClick={propose}
            >
              {t("experience.propose", undefined, "Propose")}
            </Button>
          </div>
        </div>
      </div>
    </section>
  );
}
