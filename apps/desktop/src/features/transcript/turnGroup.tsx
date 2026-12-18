import { useId, useState } from "react";
import type { ApprovalDecision, Item } from "../../types";
import { shortArgs } from "../../components/ApprovalCard";
import { humanizeAsk, humanizeTool, resolveHumanLine, type HumanLine } from "../../humanize";
import { Markdown } from "../../components/Markdown";
import { Icon } from "../../components/Icon";
import { DisclosureTrigger, DisclosureContent } from "../../components/ui/DisclosureControl";
import { useI18n } from "@delta/i18n/I18nContext";
import { formatToolDuration, toolDurationMs } from "../../toolTiming";

export type ToolItem = Extract<Item, { kind: "tool" }>;
type ApprovalItem = Extract<Item, { kind: "approval" }>;
export type AssistantItem = Extract<Item, { kind: "assistant" }>;
export type TurnItem = ToolItem | ApprovalItem | AssistantItem;

// Presentation-only mode: runtime events, approvals, and model reasoning remain untouched.
export type ActivityMode = "concise" | "process" | "detail";

// TurnGroup (§33, absorbs §7's StepGroup): the whole user-message → final-answer span collapses
// as ONE disclosure — "N steps" — with the agent's narration (assistant text followed by more
// activity in the same turn) and humanized one-line steps interleaved inside. The final assistant
// text renders as a normal bubble OUTSIDE the group (see the flush logic in Transcript below).
// Approvals fold into their tool's row as a chip; an approval with no executed call (typically
// declined) keeps its own "Wanted to …" row. Raw args+result stay one click away per row.

type TurnRow =
  | { type: "narr"; text: string }
  | { type: "step"; tool: ToolItem; approval?: ApprovalItem }
  | { type: "ask"; approval: ApprovalItem };

export function buildRows(items: TurnItem[]): TurnRow[] {
  // First pass: tool rows in order; then pair each resolved approval with the nearest
  // same-name tool that doesn't have one yet (approvals may stream before or after their call).
  const rows: TurnRow[] = items
    .filter((it): it is ToolItem | AssistantItem => it.kind !== "approval")
    // Thinking-only assistant items (no text) carry nothing narratable — skip the row.
    .filter((it) => it.kind !== "assistant" || it.text)
    .map((it) =>
      it.kind === "assistant" ? { type: "narr" as const, text: it.text } : { type: "step" as const, tool: it },
    );
  const approvals = items.filter((it): it is ApprovalItem => it.kind === "approval");
  for (const ap of approvals) {
    const at = items.indexOf(ap);
    let bestRow: Extract<TurnRow, { type: "step" }> | null = null;
    let bestDist = Infinity;
    for (let i = 0; i < items.length; i++) {
      const it = items[i];
      if (it.kind !== "tool" || it.name !== ap.name) continue;
      const row = rows.find((r) => r.type === "step" && r.tool === it) as
        | Extract<TurnRow, { type: "step" }>
        | undefined;
      if (!row || row.approval) continue;
      const dist = Math.abs(i - at);
      if (dist < bestDist) {
        bestRow = row;
        bestDist = dist;
      }
    }
    if (bestRow && ap.resolved !== "deny") bestRow.approval = ap;
    else {
      // No executed call to attach to (or it was declined) — the ask keeps its own row,
      // placed where the approval sat in the stream.
      const after = items.slice(0, at).filter((it) => it.kind !== "approval").length;
      rows.splice(after, 0, { type: "ask", approval: ap });
    }
  }
  return rows;
}

function ApprovalChip({ resolved }: { resolved: ApprovalDecision | undefined }) {
  const { t } = useI18n();
  if (resolved === "deny")
    return <span className="text-[10.5px] px-1.5 rounded-full bg-danger-soft text-danger shrink-0">{t("approval.chipDeclined", undefined, "✕ declined")}</span>;
  return (
    <span
      className="text-[10.5px] px-1.5 rounded-full bg-ok-soft text-ok shrink-0"
      title={resolved ? t("approval.chipApprovedWith", { mode: resolved.replace(/_/g, " ") }, `approved · ${resolved.replace(/_/g, " ")}`) : t("approval.chipApprovedTitle", undefined, "approved")}
    >
      {t("approval.chipApproved", undefined, "✓ approved")}
    </span>
  );
}

function LineText({ line }: { line: HumanLine }) {
  const { t } = useI18n();
  const r = resolveHumanLine(line, t);
  return (
    <span className="min-w-0 text-[13px] leading-relaxed">
      <span className="text-muted">{r.pre}</span>
      {r.obj && <span className="text-ink">{r.obj}</span>}
      {r.post && <span className="text-muted">{r.post}</span>}
    </span>
  );
}

function StepRow({ tool, approval, mode }: { tool: ToolItem; approval?: ApprovalItem; mode: ActivityMode }) {
  const { t } = useI18n();
  // Detail mode explicitly opts in to showing tool inputs/results, never model reasoning.
  const [rawOverride, setRawOverride] = useState<{ mode: ActivityMode; open: boolean } | null>(null);
  const isRaw = rawOverride?.mode === mode ? rawOverride.open : mode === "detail";
  const rawId = useId();
  const running = tool.status === "…";
  const failed = tool.status === "error";
  const interrupted = tool.status === "interrupted";
  const succeeded = tool.status === "ok";
  // An absent result, unknown future status or explicitly interrupted call is not a success.
  const state = running ? "running" : failed ? "error" : interrupted ? "interrupted" : succeeded ? "finished" : "unknown";
  const statusLabel = state === "running"
    ? t("transcript.toolRunning", undefined, "Running")
    : state === "error"
      ? t("transcript.toolFailed", undefined, "Failed")
      : state === "interrupted"
        ? t("transcript.toolInterrupted", undefined, "Interrupted")
        : state === "finished"
          ? t("transcript.toolSucceeded", undefined, "Completed")
          : t("transcript.toolUnknown", undefined, "No recorded result");
  const statusTone = failed ? "text-danger" : interrupted || state === "unknown" ? "text-warn" : running ? "text-primary" : "text-ok";
  const duration = toolDurationMs(tool);
  return (
    <div data-state={state}>
      <div className="group flex items-center gap-2 px-2 py-1.5 rounded-lg hover:bg-bg" data-testid="turn-step">
        <span className={"w-3.5 text-center text-[10px] shrink-0 " + statusTone} aria-label={statusLabel}>
          {running ? <span className="spinner" data-testid="step-running" /> : failed ? "×" : interrupted ? "■" : succeeded ? "●" : "○"}
        </span>
        <LineText
          line={
            // A refused load must not read as a success — "Used skill:" is the trust line
            // (SKILLS-SPEC §4.1 #4), so a blocked attempt gets honest wording instead.
            tool.name === "load_skill" && tool.preview?.includes('"error"')
              ? { pre: t("transcript.triedSkill", undefined, "Tried skill: "), obj: String(tool.args?.name ?? ""), post: t("transcript.triedSkillUnavailable", undefined, " — not available") }
              : humanizeTool(tool.name, tool.args)
          }
        />
        {approval && <ApprovalChip resolved={approval.resolved} />}
        {!!tool.standingRule && (
          <span
            className="text-[10.5px] px-1.5 rounded-full bg-surface-2 text-ink border border-line-strong shrink-0"
            data-testid="tool-standing-rule"
            title={t("transcript.autoAllowedTitle", { rule: tool.standingRule }, `Auto-allowed by this automation's standing approval: ${tool.standingRule}. Revoke on its Automations page.`)}
          >
            {t("transcript.autoAllowed", undefined, "auto-allowed")}
          </span>
        )}
        {!!tool.hidden && (
          <span
            className="text-[11px] text-warn shrink-0"
            data-testid="tool-hidden-count"
            title={t("transcript.hiddenCountTitle", undefined, "Removed by your privacy filters before the agent saw the results — agents get no trace of these.")}
          >
            {t("transcript.hiddenCount", { n: tool.hidden }, `${tool.hidden} hidden`)}
          </span>
        )}
        <span data-testid="step-status" className={"text-[10.5px] shrink-0 " + statusTone}>{statusLabel}</span>
        {duration !== null && (
          <span
            data-testid="tool-duration"
            className="text-[10.5px] tabular-nums text-muted shrink-0"
            title={t("transcript.toolDurationSource", undefined, "Elapsed between runtime start and finish events")}
          >{formatToolDuration(duration)}</span>
        )}
        <DisclosureTrigger
          isOpen={isRaw}
          contentId={rawId}
          className="ml-auto shrink-0 inline-flex items-center gap-1 rounded-md px-2 py-1 text-[11px] text-muted hover:bg-surface-2 hover:text-ink cursor-pointer"
          onClick={() => setRawOverride({ mode, open: !isRaw })}
          data-testid="tool-details-toggle"
        >
          {t("transcript.toolDetails", undefined, "Details")}
          <Icon name="chevronDown" size={12} className={isRaw ? "rotate-180" : ""} />
        </DisclosureTrigger>
      </div>
      <DisclosureContent
        isOpen={isRaw}
        id={rawId}
        label={t("transcript.toolDetails", undefined, "Details") + " — " + tool.name}
        className="ml-8 mr-2 my-1 px-3 py-2 rounded-lg border border-line bg-bg text-[11.5px] leading-relaxed"
        testId="tool-detail-panel"
      >
        <div className="text-faint font-medium mb-1">{t("transcript.toolInput", undefined, "Call and input")}</div>
        <pre className="font-mono text-muted whitespace-pre-wrap break-all max-h-48 overflow-auto">{tool.name}{"  "}{shortArgs(tool.args)}</pre>
        {running ? (
          <div className="mt-2 text-primary" data-testid="tool-detail-pending">
            {t("transcript.toolPending", undefined, "Waiting for tool result…")}
          </div>
        ) : tool.preview ? (
          <div className="mt-2" data-testid="tool-detail-output">
            <div className="text-faint font-medium mb-1">{t("transcript.toolOutput", undefined, "Result")}</div>
            <pre className="font-mono text-muted whitespace-pre-wrap break-all max-h-56 overflow-auto">{tool.preview.length > 1500 ? tool.preview.slice(0, 1500) + "\n…" : tool.preview}</pre>
          </div>
        ) : null}
      </DisclosureContent>
    </div>
  );
}

export function TurnGroup({
  items,
  isLive,
  streamingText,
  stepOffset = 0,
  mode,
}: {
  items: TurnItem[];
  isLive?: boolean;
  mode: ActivityMode;
  // Sub-threshold streamed text belongs to THIS group (§33 ref #3): collapsed → it rides
  // the header as the live line; expanded → the small quiet line under the steps.
  streamingText?: string;
  // Steps already taken earlier in the same request (in groups split by a question).
  stepOffset?: number;
}) {
  const { t } = useI18n();
  // Turns start COLLAPSED, running or not (owner call 2026-07-14) — the header's live
  // line is the pulse; expanding is opt-in.
  const rows = buildRows(items);
  const tools = items.filter((it): it is ToolItem => it.kind === "tool");
  const running = isLive || tools.some((t) => t.status === "…");
  const [userToggle, setUserToggle] = useState<{ mode: ActivityMode; open: boolean } | null>(null);
  const isOpen = userToggle?.mode === mode ? userToggle.open : mode !== "concise";
  const lastNarr = [...items].reverse().find((it): it is AssistantItem => it.kind === "assistant");
  // A live call takes precedence over stale narration, but newer streamed text is authoritative.
  // Only use events that exist; never manufacture reasoning or a percent-complete estimate.
  const activeCall = [...tools].reverse().find((tool) => tool.status === "…");
  const activeLine = activeCall ? resolveHumanLine(humanizeTool(activeCall.name, activeCall.args), t) : null;
  const currentAction = activeLine ? [activeLine.pre, activeLine.obj, activeLine.post].filter(Boolean).join("").trim() : "";
  const liveLine = streamingText || currentAction || lastNarr?.text || "";

  const nSteps = stepOffset + rows.filter((r) => r.type !== "narr").length;
  const declined = items.filter((it) => it.kind === "approval" && it.resolved === "deny").length;
  const hiddenTotal = tools.reduce((n, t) => n + (t.hidden || 0), 0);
  const stepsLabel = t("transcript.stepCount", { n: nSteps, s: nSteps === 1 ? "" : "s" }, `${nSteps} step${nSteps === 1 ? "" : "s"}`);
  // Only real results count as finished; missing results and interruptions must not inflate this.
  const finishedCalls = tools.filter((tool) => tool.status === "ok" || tool.status === "error").length;
  const failures = tools.filter((tool) => tool.status === "error").length;
  const interruptedCalls = tools.filter((tool) => tool.status === "interrupted").length;
  const unknownCalls = tools.filter((tool) => !["…", "ok", "error", "interrupted"].includes(tool.status)).length;

  return (
    <details className="stepgroup" open={isOpen}>
      <summary
        className="stepgroup-head flex items-center gap-2 py-0.5 cursor-pointer select-none text-[12.5px] text-faint hover:text-muted"
        onClick={(e) => {
          e.preventDefault(); // drive open/closed from state, not the native toggle
          setUserToggle({ mode, open: !isOpen });
        }}
      >
        <span className={"chev inline-block transition-transform" + (isOpen ? " rotate-90" : "")}>›</span>
        <span>
          <span>{running ? t("transcript.runningSteps", { label: stepsLabel }, `Running ${stepsLabel}…`) : stepsLabel}</span>
          {running && tools.length > 1 && (
            <span className="text-faint" data-testid="turn-tool-progress">
              {" · "}{t("transcript.toolProgress", { done: finishedCalls, total: tools.length }, String(finishedCalls) + "/" + tools.length + " tools finished")}
            </span>
          )}
          {failures > 0 && (
            <span className="text-danger" data-testid="turn-failed-count">
              {" · "}{t("transcript.failedCount", { n: failures }, failures + " failed")}
            </span>
          )}
          {interruptedCalls > 0 && (
            <span className="text-warn" data-testid="turn-interrupted-count">
              {" · "}{t("transcript.interruptedCount", { n: interruptedCalls }, interruptedCalls + " interrupted")}
            </span>
          )}
          {unknownCalls > 0 && (
            <span className="text-warn" data-testid="turn-unknown-count">
              {" · "}{t("transcript.unknownCount", { n: unknownCalls }, unknownCalls + " without results")}
            </span>
          )}
          {declined > 0 && (
            <>
              {" · "}
              <span className="text-danger" data-testid="stepgroup-declined">
                {t("transcript.declinedCount", { n: declined }, `${declined} declined`)}
              </span>
            </>
          )}
          {hiddenTotal > 0 && (
            <>
              {" · "}
              <span className="text-warn" data-testid="stepgroup-hidden">
                {t("transcript.hiddenByFilters", { n: hiddenTotal }, `${hiddenTotal} hidden by your filters`)}
              </span>
            </>
          )}
        </span>
        {running && !isOpen && liveLine && (
          <span className="min-w-0 flex-1 truncate" data-testid="turn-live-line">
            · {liveLine}
          </span>
        )}
      </summary>
      {isOpen && (
        <ol
          className="ml-1.5 mt-1 pl-2 border-l-2 border-line flex flex-col gap-0.5 list-none"
          aria-label={t("transcript.executionTimeline", undefined, "Agent execution timeline")}
          data-testid="agent-execution-timeline"
        >
          {rows.map((row, i) =>
            row.type === "narr" ? (
              <li className="turn-narr px-2 py-1 text-[13px] text-muted max-w-[60ch]" key={`narr-${i}`} data-testid="turn-narration">
                <Markdown text={row.text} />
              </li>
            ) : row.type === "ask" ? (
              <li className="flex items-baseline gap-2 px-2 py-0.5" key={`ask-${i}`} data-testid="turn-ask">
                <span className={"w-3.5 text-center text-[10px] shrink-0 " + (row.approval.resolved === "deny" ? "text-danger" : "text-ok")}>●</span>
                <LineText line={humanizeAsk(row.approval.name, row.approval.args)} />
                <ApprovalChip resolved={row.approval.resolved} />
              </li>
            ) : (
              // The call ID survives streamed status changes and preserves an opened inspector.
              <li key={`tool-${row.tool.id}`} data-testid="timeline-tool" data-call-id={row.tool.id}>
                <StepRow tool={row.tool} approval={row.approval} mode={mode} />
              </li>
            ),
          )}
          {streamingText && (
            <li
              className="turn-narr px-2 py-1 text-[13px] text-muted max-w-[60ch]"
              data-testid="turn-live-stream"
            >
              <Markdown text={streamingText} />
              <span className="stream-cursor">▍</span>
            </li>
          )}
        </ol>
      )}
    </details>
  );
}
