import { useEffect, useState } from "react";
import { useI18n } from "@delta/i18n/I18nContext";
import { Icon } from "./Icon";

// The foot of a running transcript: how long the turn has run, over a hairline, then what it is
// waiting on: the user's decision, a provider retry (with its attempt count), the step the agent is
// on, or the agent itself. It is the one place the run's state is written out; the composer's
// button says Stop or Stopping.
export function LiveRunStatus({
  startedAt,
  retry,
  isAwaitingUser,
  isStopping,
  step,
}: {
  startedAt: number | null;
  retry: { attempt: number; max: number } | null;
  isAwaitingUser: boolean;
  isStopping: boolean;
  step: { label: string } | null;
}) {
  const { t } = useI18n();
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, []);
  const seconds = startedAt ? Math.max(0, Math.floor((now - startedAt) / 1000)) : 0;
  const minutes = Math.floor(seconds / 60);
  const elapsed =
    minutes > 0
      ? t("run.elapsed.minutes", { m: minutes, s: seconds % 60 }, `${minutes}m ${seconds % 60}s`)
      : t("run.elapsed.seconds", { s: seconds }, `${seconds}s`);
  return (
    <div
      className="live-run-status"
      aria-live="polite"
      data-testid="live-run-status"
      data-run-state={isAwaitingUser ? "awaiting" : "running"}
    >
      <div className={"waiting-row live-run-line" + (retry && !isAwaitingUser ? " live-run-retry" : "")}>
        {isAwaitingUser ? <Icon name="hand" size={14} /> : <span className="spinner" aria-hidden="true" />}
        <span>
          {isAwaitingUser
            ? t("run.detail.awaiting", undefined, "Waiting for your decision")
            : retry
              ? t("run.detail.retrying", { n: retry.attempt, max: retry.max }, `Request failed · retrying (${retry.attempt}/${retry.max})`)
              : isStopping
                ? t("run.detail.stopping", undefined, "Stopping…")
                : step
                  ? step.label
                  : t("transcript.waitingForAgent", undefined, "Waiting for agent…")}
        </span>
        {startedAt && (
          <span className="live-run-elapsed">· {t("run.takenTime", { time: elapsed }, `${elapsed} elapsed`)}</span>
        )}
      </div>
    </div>
  );
}

export function WaitingForAgent({ label }: { label?: string }) {
  const { t } = useI18n();
  return (
    <div className="waiting-transcript">
      <div className="waiting-row" aria-live="polite">
        <span>{label || t("transcript.waitingAgent", undefined, "Thinking…")}</span>
        <span className="thinking-dots" aria-hidden="true"><span /><span /><span /></span>
      </div>
    </div>
  );
}
