import { useEffect, useId, useRef, useState } from "react";
import { useI18n } from "@delta/i18n/I18nContext";
import { Icon } from "../../components/Icon";
import { Button } from "../../components/ui/Button";
import { DisclosureTrigger, DisclosureContent } from "../../components/ui/DisclosureControl";

// Server-side notices persist raw English markers ("Interrupted.", "Context compacted",
// "Stopped: max iterations reached.", "Error: …", "Model switched to …"). The wire and
// history format stays untouched; the known markers localize at render. Unknown text passes
// through verbatim (audit information is never rewritten).
// The runtime's line when a model refuses tool definitions (rust: runtime/model_turn.rs). Must match it exactly.
export const TOOLS_REFUSED_TEXT =
  "This model does not accept tool calls, so it answers without tools. Web search still works: the model asks for a search in text and Delta runs it.";

export function localizeNoticeText(
  text: string,
  t: (key: string, vars?: Record<string, string | number>, fallback?: string) => string,
): string {
  if (text === "Interrupted.") return t("transcript.interrupted", undefined, "Interrupted.");
  if (text === "Stopped: max iterations reached.")
    return t("transcript.maxIterations", undefined, "Stopped: max iterations reached.");
  if (text.startsWith("Context compacted"))
    return t("transcript.contextCompacted", undefined, text);
  if (text === "That message was rejected.")
    return t("transcript.rejected", undefined, "That message was rejected.");
  if (text === "Model switched") return t("transcript.modelSwitched", undefined, "Model switched");
  // The runtime's marker carries ids only: the memory text never reaches the transcript.
  const memory = text.match(/^Memory injected: (\d+) \(ids /);
  if (memory) return t("transcript.memoryInjected", { n: memory[1] }, text);
  if (text === TOOLS_REFUSED_TEXT) return t("transcript.toolsRefused", undefined, text);
  const switched = text.match(/^Model switched to (.+)$/);
  if (switched)
    return t("transcript.modelSwitchedTo", { model: switched[1] }, `Model switched to ${switched[1]}`);
  if (text.startsWith("Error: "))
    return (
      t("transcript.errorPrefix", undefined, "Error: ") +
      text.slice("Error: ".length)
    );
  return text;
}

/** Error/warn notice with view-then-collapse behavior: born expanded so the error is
    readable immediately, auto-collapses to a one-line summary after a few idle seconds
    (a long raw API dump used to sit in the transcript forever), and re-expands on click.
    Hovering pauses the collapse — actively reading it counts as "not yet viewed".
    Hierarchy: the reason is the message, Retry is the action, technical details the
    weak disclosure. `repeatCount` > 1 collapses N identical consecutive failures into
    this one notice with a "retried N-1 times" suffix (display merge only — every
    error stays in the item history/audit). */
export function CollapsibleNotice({
  text,
  providerError,
  showRetry,
  retrying,
  onRetry,
  onSwitchModel,
  repeatCount = 1,
}: {
  text: string;
  providerError?: boolean;
  showRetry?: boolean;
  retrying?: boolean;
  onRetry?: () => void;
  onSwitchModel?: () => void;
  repeatCount?: number;
}) {
  const { t } = useI18n();
  const [isExpanded, setExpanded] = useState(false);
  const detailsId = useId();
  const [isCopied, setCopied] = useState(false);
  const hoverRef = useRef(false);
  // Auto-collapse once the user has had a chance to read it (and isn't mid-read).
  useEffect(() => {
    if (!isExpanded) return;
    const timer = setTimeout(() => {
      if (!hoverRef.current) setExpanded(false);
    }, 6000);
    return () => clearTimeout(timer);
  }, [isExpanded]);
  const firstLine = text.split("\n", 1)[0] || text;
  const summary = providerError
    ? t(
        "errors.provider.temporarilyUnavailable",
        undefined,
        "Provider temporarily unavailable. You can retry.",
      )
    : localizeNoticeText(firstLine, t);
  const hasDetails = providerError || text.includes("\n") || text.length > 140;
  const retried = repeatCount - 1;
  return (
    <div
      className={"notice notice-error" + (isExpanded ? " expanded" : "")}
      onMouseEnter={() => {
        hoverRef.current = true;
      }}
      onMouseLeave={() => {
        hoverRef.current = false;
      }}
    >
      <span className="notice-error-line">
        <span className="min-w-0">
          {summary}
          {retried > 0 && (
            <span className="text-faint">
              {" · "}
              {t("transcript.errorRetried", { n: retried }, `retried ${retried}×`)}
            </span>
          )}
        </span>
        {retrying && (
          <span className="text-faint text-[11px] shrink-0" data-testid="notice-retrying">
            {t("transcript.retrying", undefined, "Retrying…")}
          </span>
        )}
        <span className="ml-auto flex items-center gap-2 shrink-0">
          {hasDetails && (
            <DisclosureTrigger
              isOpen={isExpanded}
              contentId={detailsId}
              className="text-[11px] text-faint hover:text-muted"
              onClick={() => setExpanded((current) => !current)}
            >
              {isExpanded
                ? t("transcript.errorHide", undefined, "Hide details")
                : t("transcript.errorShow", undefined, "Show details")}
            </DisclosureTrigger>
          )}
          {showRetry && providerError && onSwitchModel && (
            <Button
              size="sm"
              data-testid="notice-switch-model"
              onClick={(e) => {
                e.stopPropagation();
                onSwitchModel();
              }}
            >
              {t("transcript.switchModel", undefined, "Switch model")}
            </Button>
          )}
          {showRetry && (
            <Button
              size="sm"
              data-testid="notice-retry"
              onClick={(e) => {
                e.stopPropagation();
                onRetry?.();
              }}
            >
              {t("transcript.retry", undefined, "Retry")}
            </Button>
          )}
        </span>
      </span>
      <DisclosureContent isOpen={isExpanded && hasDetails} id={detailsId}
        label={t("transcript.errorShow", undefined, "Show details")}
        className="mt-2 rounded-md border border-line bg-bg/70 p-2 text-left text-[11.5px] font-mono whitespace-pre-wrap break-all">
          <div>{text}</div>
          <button
            type="button"
            className="mt-1.5 font-sans text-faint hover:text-ink"
            onClick={() => {
              void navigator.clipboard?.writeText(text);
              setCopied(true);
            }}
          >
            {isCopied
              ? t("transcript.copied", undefined, "Copied")
              : t("transcript.copyDetails", undefined, "Copy details")}
          </button>
      </DisclosureContent>
    </div>
  );
}

/** One quiet line for the collapsed disclosure: the first non-empty line, flattened and clipped.
 *  Kept for the expanded body's preview and for callers that want a plain-language summary. */
export function thinkingSummary(text: string, max = 80): string {
  const first = text.split(/\r?\n/).map((l) => l.replace(/^[#>*\-\s]+/, "").replace(/\s+/g, " ").trim()).find(Boolean) ?? "";
  return first.length > max ? first.slice(0, max - 1).trimEnd() + "…" : first;
}

export function ThinkingBlock({ text, isLive }: { text: string; isLive?: boolean }) {
  const { t } = useI18n();
  const [isOpen, setOpen] = useState(false);
  const bodyId = `thinking-body-${useId()}`;
  // A collapsed disclosure announces that something is hidden; it must not preview what is
  // hidden. Rendering the first line of the reasoning next to the label told the reader the
  // block was open while it was shut — and leaked half a sentence that broke mid-clause.
  return (
    <div className="thinking">
      <DisclosureTrigger
        isOpen={isOpen}
        contentId={bodyId}
        className="thinking-head"
        onClick={() => setOpen((v) => !v)}
        data-testid="thinking-toggle"
      >
        <Icon name="chevronDown" size={12} className={"thinking-caret" + (isOpen ? " open" : "")} />
        <span>
          {isLive ? t("transcript.thinkingLive", undefined, "Thinking") : t("transcript.thoughtProcess", undefined, "Thought process")}
          {isLive && <span className="thinking-dots" aria-hidden="true"><span /><span /><span /></span>}
        </span>
      </DisclosureTrigger>
      <DisclosureContent isOpen={isOpen} id={bodyId}
        label={isLive ? t("transcript.thinkingLive", undefined, "Thinking") : t("transcript.thoughtProcess", undefined, "Thought process")}
        className="thinking-body" testId="thinking-body">
        {text}
      </DisclosureContent>
    </div>
  );
}
