import { useState } from "react";
import type { UndoFilesResult, Item } from "../../types";
import { Icon } from "../../components/Icon";
import { OPEN_ARTIFACT_EVENT } from "../../components/Markdown";
import { useI18n } from "@delta/i18n/I18nContext";

export interface DeliveredFile {
  path: string;
  /** Where the runtime kept the file this one replaced, when it replaced one. */
  previous?: string;
}

/** The earlier version the runtime kept for `path`, read from the tool's stored result. */
function previousVersionOf(preview: string | undefined, path: string): string | undefined {
  if (!preview) return undefined;
  try {
    const artifacts = JSON.parse(preview)?.artifacts;
    if (!Array.isArray(artifacts)) return undefined;
    const match = artifacts.find((a) => a && typeof a.previous_version === "string" && (a.path === path || !a.path));
    return match?.previous_version;
  } catch {
    return undefined; // a live preview can be cut short; the stored result is complete
  }
}

/** Files the last request wrote or edited, newest last, one row per path. */
export function deliveredSinceUser(items: Item[]): DeliveredFile[] {
  let from = 0;
  items.forEach((it, i) => {
    if (it.kind === "user") from = i + 1;
  });
  const files: DeliveredFile[] = [];
  for (const it of items.slice(from)) {
    if (it.kind !== "tool" || !DELIVERY_TOOLS.has(it.name)) continue;
    if (it.status === "…" || /^(error|denied|failed)/i.test(it.status)) continue;
    const path = typeof it.args?.path === "string" ? it.args.path : "";
    if (!path) continue;
    const previous = previousVersionOf(it.preview, path);
    const seen = files.find((f) => f.path === path);
    if (seen) seen.previous = seen.previous ?? previous;
    else files.push({ path, ...(previous ? { previous } : {}) });
  }
  return files;
}

export const filesSinceUser = (items: Item[]): string[] =>
  deliveredSinceUser(items).map((f) => f.path);

const DELIVERY_TOOLS = new Set([
  "write_file",
  "create_document",
  "edit_document",
  "apply_patch",
  "apply_unified_diff",
  "replace_in_file",
]);

/** Tool calls the last request made: a request with a real workflow behind it is worth keeping. */
export function stepsSinceUser(items: Item[]): number {
  let from = 0;
  items.forEach((it, i) => {
    if (it.kind === "user") from = i + 1;
  });
  return items.slice(from).filter((it) => it.kind === "tool").length;
}

/** Fewest tool calls before "Save as skill" is offered. */
export const SKILL_MIN_STEPS = 3;

/** What the finished request produced, with a way to open each file and to keep the method. */
export function DeliveryCard({
  files,
  onSaveAsSkill,
  onRestoreVersion,
  onUndoAll,
}: {
  files: DeliveredFile[];
  onSaveAsSkill?: () => void;
  onRestoreVersion?: (backup: string, target: string) => Promise<string | null>;
  onUndoAll?: () => Promise<UndoFilesResult>;
}) {
  const { t } = useI18n();
  // Undoing every file is two steps (it removes files the request made), then says what it did.
  const [undoStep, setUndoStep] = useState<"idle" | "confirm" | "working" | "done">("idle");
  const [undoResult, setUndoResult] = useState<UndoFilesResult | null>(null);
  // path -> "restored" or an error message, once the user has tried to put the old version back.
  const [restored, setRestored] = useState<Record<string, string>>({});
  const baseName = (p: string) => p.replace(/\\/g, "/").split("/").pop() || p;
  return (
    <div className="delivery-card" data-testid="delivery-card">
      {files.length > 0 && (
        <div className="delivery-title">
          {t("transcript.deliveredTitle", { n: files.length }, `Files from this request (${files.length})`)}
        </div>
      )}
      {files.map(({ path, previous }) => (
        <div key={path} className="delivery-line">
          <button
            className="delivery-row"
            title={path}
            data-testid="delivery-open"
            onClick={() => window.dispatchEvent(new CustomEvent(OPEN_ARTIFACT_EVENT, { detail: { path } }))}
          >
            <Icon name="file" size={13} />
            <span className="min-w-0 truncate">{baseName(path)}</span>
            <span className="delivery-open">{t("transcript.deliveredOpen", undefined, "Preview")}</span>
          </button>
          {previous && onRestoreVersion && (
            <div className="delivery-replaced">
              <span>{t("transcript.replacedExisting", undefined, "This replaced an existing file.")}</span>
              {restored[path] === "ok" ? (
                <span data-testid="restore-done">{t("transcript.restored", undefined, "Earlier version restored")}</span>
              ) : (
                <button
                  className="delivery-restore"
                  data-testid="restore-version"
                  onClick={async () => {
                    const error = await onRestoreVersion(previous, path);
                    setRestored((cur) => ({ ...cur, [path]: error ?? "ok" }));
                  }}
                >
                  {t("transcript.restoreEarlier", undefined, "Restore the earlier version")}
                </button>
              )}
              {restored[path] && restored[path] !== "ok" && (
                <span className="text-danger" data-testid="restore-error">{restored[path]}</span>
              )}
            </div>
          )}
        </div>
      ))}
      {onUndoAll && files.length > 0 && (
        <div className="delivery-undo" data-testid="delivery-undo">
          {undoStep === "idle" && (
            <button
              className="delivery-skill"
              data-testid="undo-run-files"
              title={t("transcript.undoFilesHint", undefined, "Put back the files this request replaced and take out the ones it made. Nothing is deleted: Delta keeps them in the task folder's .delta/versions.")}
              onClick={() => setUndoStep("confirm")}
            >
              {t("transcript.undoFiles", undefined, "Undo these file changes")}
            </button>
          )}
          {undoStep === "confirm" && (
            <span className="delivery-undo-confirm">
              <span>{t("transcript.undoFilesConfirm", { n: files.length }, `Undo the changes to ${files.length} file(s)?`)}</span>
              <button
                className="delivery-skill"
                data-testid="undo-run-files-confirm"
                onClick={async () => {
                  setUndoStep("working");
                  const result = await onUndoAll().catch(
                    (): UndoFilesResult => ({ ok: false, error: "unreachable" }),
                  );
                  setUndoResult(result);
                  setUndoStep("done");
                }}
              >
                {t("transcript.undoFilesYes", undefined, "Undo")}
              </button>
              <button className="delivery-skill" data-testid="undo-run-files-cancel" onClick={() => setUndoStep("idle")}>
                {t("transcript.undoFilesNo", undefined, "Keep")}
              </button>
            </span>
          )}
          {undoStep === "working" && <span className="rail-muted">{t("common.loading")}</span>}
          {undoStep === "done" && undoResult && (
            <span data-testid="undo-run-files-result" className={undoResult.ok ? "delivery-undo-ok" : "text-danger"}>
              {undoResult.ok
                ? t(
                    "transcript.undoFilesDone",
                    {
                      restored: undoResult.restored?.length ?? 0,
                      removed: undoResult.removed?.length ?? 0,
                      skipped: undoResult.skipped?.length ?? 0,
                    },
                    "Restored {restored}, removed {removed}; {skipped} left alone because they changed since.",
                  )
                : undoResult.error || t("transcript.restoreFailed")}
            </span>
          )}
        </div>
      )}
      {onSaveAsSkill && (
        <button
          className="delivery-skill"
          data-testid="save-as-skill"
          title={t("transcript.saveAsSkillHint", undefined, "Delta writes up how it did this as a reusable skill. Nothing is saved until you approve it.")}
          onClick={onSaveAsSkill}
        >
          {t("transcript.saveAsSkill", undefined, "Save as skill")}
        </button>
      )}
    </div>
  );
}
