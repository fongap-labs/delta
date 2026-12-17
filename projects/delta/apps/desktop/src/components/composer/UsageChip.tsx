import { useState } from "react";
import { useI18n } from "@delta/i18n/I18nContext";
import type { SessionUsage } from "../../types";
import { formatTokens, totalTokens } from "../../usage";
import { shortModel } from "./modelLabel";

// Token-usage chip + popover (OPE-42). Trigger: a tiny context-fill meter (only when the
// active model's window is known) + the session's total token count. Click → per-model
// breakdown. Tokens only, never dollars (true cost is unknowable client-side — discounted
// pricing, per-provider cache billing).
export function UsageChip({
  usage,
  contextWindow,
  contextBar,
  model,
  modelLabels,
}: {
  usage: SessionUsage;
  contextWindow?: number;
  contextBar?: boolean;
  model: string;
  modelLabels?: Record<string, string>;
}) {
  const { t } = useI18n();
  const [isOpen, setOpen] = useState(false);
  const total = totalTokens(usage);
  const pct = contextWindow
    ? Math.min(100, Math.round((usage.context / contextWindow) * 100))
    : null;
  // Settings can hide the bar; without a known window there is nothing to fill either.
  const showBar = pct !== null && contextBar === true;
  const labelFor = (id: string) =>
    id === "unknown" ? t("usage.unknownModel", undefined, "Unknown model") : modelLabels?.[id] || shortModel(id);
  // One field per line, session-summed (owner ask 2026-07-28). Values are cumulative
  // across the whole session, never just the last turn; "Input" is the fresh
  // (uncached) share — the cached share sits in the cache rows at its own price.
  const stat = (labelKey: string, labelFallback: string, value: number) => (
    <div className="flex items-baseline justify-between text-[11.5px] leading-snug">
      <span className="text-faint">{t(labelKey, undefined, labelFallback)}</span>
      <span className="text-ink tabular-nums">{formatTokens(value)}</span>
    </div>
  );
  return (
    <div className="relative">
      <button
        className="inline-flex items-center gap-1.5 px-2 py-1 rounded-lg text-[11.5px] text-muted hover:text-ink hover:bg-bg shrink-0"
        onClick={() => setOpen((v) => !v)}
        aria-haspopup="menu"
        aria-expanded={isOpen}
        aria-label={t("usage.aria", undefined, "Token usage")}
        title={
          showBar
            ? t("usage.titleBar", { pct, total: formatTokens(total) }, `Context window ${pct}% full · ${formatTokens(total)} tokens this session`)
            : t("usage.titleCount", { total: formatTokens(total) }, `Token usage this session: ${formatTokens(total)}`)
        }
        data-testid="usage-chip"
      >
        {/* The bar is the context-window fill; pairing it with the session TOTAL read as
            "total is N% of the window", which it never was. Bar alone when we have a
            window, the session total only when we don't (so the chip is never empty). */}
        {showBar ? (
          <span className="w-12 h-1.5 rounded-full bg-line overflow-hidden" aria-hidden="true">
            <span
              className="block h-full bg-primary transition-all"
              style={{ width: `${Math.max(pct as number, 4)}%` }}
            />
          </span>
        ) : (
          <span className="tabular-nums">{formatTokens(total)}</span>
        )}
      </button>
      {isOpen && (
        <>
          <div className="fixed inset-0 z-30" onClick={() => setOpen(false)} />
          <div
            className="absolute z-40 bottom-full mb-1 right-0 w-[280px] rounded-xl border border-line bg-panel shadow-2xl p-3"
            role="menu"
            data-testid="usage-popover"
          >
            {contextWindow ? (
              <div className="mb-2.5">
                <div className="text-[10.5px] uppercase tracking-[0.06em] text-faint font-semibold mb-1">
                  {t("usage.contextWindow", undefined, "Context window")}
                </div>
                <div className="h-1.5 rounded-full bg-line overflow-hidden">
                  <div
                    className="h-full bg-primary transition-all"
                    style={{ width: `${pct}%` }}
                  />
                </div>
                <div className="mt-1 text-[11.5px] text-muted tabular-nums">
                  {formatTokens(usage.context)} of {formatTokens(contextWindow)} · {pct}%
                </div>
              </div>
            ) : usage.context > 0 ? (
              <div className="mb-2.5 text-[11.5px] text-muted tabular-nums">
                {t("usage.inContextNow", { n: formatTokens(usage.context) }, `In context now: ${formatTokens(usage.context)} tokens`)}
              </div>
            ) : null}
            <div className="text-[10.5px] uppercase tracking-[0.06em] text-faint font-semibold mb-1">
              {t("usage.sessionTotals", undefined, "Session totals")}
            </div>
            <div className="flex flex-col gap-1.5">
              {Object.entries(usage.byModel).map(([id, t]) => (
                <div key={id}>
                  <div className="text-[12px] text-ink font-medium truncate" title={id}>
                    {labelFor(id)}
                  </div>
                  {/* Every row is a session sum. With a cache split, the input rows are
                      the three BILLING CLASSES of input (each priced differently) and
                      read as components: uncached + cache reads + cache writes = total.
                      Without one (compatible endpoints), plain "Input" says it all. */}
                  <div className="mt-0.5 flex flex-col gap-0.5">
                    {t.cache_read + t.cache_write > 0 ? (
                      <>
                        {stat("usage.uncached", "Uncached input", t.input)}
                        {stat("usage.cacheReads", "Cache reads", t.cache_read)}
                        {stat("usage.cacheWrites", "Cache writes", t.cache_write)}
                        {stat("usage.totalInput", "Total input", t.input + t.cache_read + t.cache_write)}
                      </>
                    ) : (
                      stat("usage.input", "Input", t.input)
                    )}
                    {stat("usage.output", "Output", t.output)}
                  </div>
                </div>
              ))}
            </div>
            <div className="mt-2 pt-2 border-t border-line flex items-baseline justify-between text-[11.5px]">
              <span className="text-faint">{t("usage.total", undefined, "Total")}</span>
              <span className="text-ink tabular-nums">{formatTokens(total)} tokens</span>
            </div>
            {model && !modelLabels?.[model] && contextWindow === undefined && (
              <div className="mt-1 text-[10.5px] text-faint leading-snug">
                {t("usage.noMeter", undefined, "Context meter unavailable for custom models.")}
              </div>
            )}
          </div>
        </>
      )}
    </div>
  );
}
