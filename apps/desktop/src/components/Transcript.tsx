import { Fragment, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import type { ApprovalDecision, Attachment, Item, UndoFilesResult } from "../types";
import { Markdown } from "./Markdown";
import { ConnectorMessageCard } from "./ConnectorMessageCard";
import { MemorySuggestion } from "./MemorySuggestion";
import { Icon } from "./Icon";
import { IconButton } from "./ui/IconButton";
import { useI18n } from "@delta/i18n/I18nContext";
import { interruptedAnchor, retryAnchor } from "../features/transcript/anchors";
import {
  CollapsibleNotice,
  ThinkingBlock,
  localizeNoticeText,
} from "../features/transcript/notices";
import {
  TurnGroup,
  buildRows,
  type ActivityMode,
  type AssistantItem,
  type TurnItem,
} from "../features/transcript/turnGroup";
import {
  DeliveryCard,
  deliveredSinceUser,
  stepsSinceUser,
  SKILL_MIN_STEPS,
} from "../features/transcript/delivery";

export { thinkingSummary } from "../features/transcript/notices";
export { interruptedAnchor };
export { deliveredSinceUser, filesSinceUser } from "../features/transcript/delivery";

// Long user pastes swallow the transcript (owner ask 2026-07-30): clamp past a generous
// threshold with a more…/less… toggle. Normal typed messages never see the control; the
// full text still drives copy (BubbleMeta) and is what the model received.
const USER_CLAMP_CHARS = 1200;

// Blocks rendered per window in a long session; older blocks wait behind one click.
export const TRANSCRIPT_RENDER_WINDOW = 150;

function ClampedUserText({ text }: { text: string }) {
  const { t } = useI18n();
  const [isOpen, setOpen] = useState(false);
  if (text.length <= USER_CLAMP_CHARS) return <>{text}</>;
  return (
    <>
      {isOpen ? text : text.slice(0, USER_CLAMP_CHARS).trimEnd() + "…"}
      <button
        type="button"
        onClick={() => setOpen((o) => !o)}
        className="block ml-auto mt-1.5 text-[12.5px] font-medium opacity-75 hover:opacity-100"
      >
        {isOpen ? t("transcript.less", undefined, "less…") : t("transcript.more", undefined, "more…")}
      </button>
    </>
  );
}

// Hover affordances for a message bubble (FB-005): copy the raw text + the message's time.
// Lives in a ZERO-HEIGHT strip under the bubble (absolute, inside the transcript's 20px gap)
// so revealing it on group-hover never shifts the layout. `ts` is unix seconds — canonical
// messages carry it, pre-stamp history doesn't, so the time simply omits itself when absent.
function BubbleMeta({
  text,
  ts,
  align,
  actions,
}: {
  text: string;
  ts?: number;
  align: "left" | "right";
  /** Extra inline actions (e.g. Edit) rendered after the time, before copy. */
  actions?: ReactNode;
}) {
  const { t } = useI18n();
  const [isCopied, setCopied] = useState(false);
  const when = typeof ts === "number" ? new Date(ts * 1000) : null;
  // One strip for every bubble, always visible at rest: the time and the actions (copy, edit,
  // regenerate…) sit at the same contrast on every message, so a reader never has to hover to
  // find out which controls a message has. Only the emphasis changes on hover. Pre-stamp history
  // carries no `ts`, so it simply has no time to show.
  const strip = "opacity-70 hover:opacity-100 focus-within:opacity-100 ";
  const copy = () => {
    // "Copied" only after the write actually lands — WebKit can reject outside a
    // trusted gesture, and claiming success on a silent no-op would gaslight the user.
    navigator.clipboard
      ?.writeText(text)
      .then(() => {
        setCopied(true);
        window.setTimeout(() => setCopied(false), 1200);
      })
      .catch(() => {});
  };
  return (
    <div className="relative h-0 select-none">
      <div
        className={
          "absolute top-1 flex items-center gap-1.5 text-[10.5px] leading-none text-faint whitespace-nowrap transition-opacity " +
          strip +
          (align === "right" ? "right-0" : "left-0")
        }
      >
        {when && (
          <span data-testid="bubble-ts" title={when.toLocaleString()}>
            {when.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })}
          </span>
        )}
        {actions}
        <button
          className="flex items-center cursor-pointer hover:text-muted"
          data-testid="bubble-copy"
          title={t("transcript.copyMessage", undefined, "Copy message")}
          onClick={copy}
        >
          {isCopied ? t("transcript.copied", undefined, "Copied") : <Icon name="copy" size={11} />}
        </button>
      </div>
    </div>
  );
}



interface Props {
  items: Item[];
  onApprove: (decision: ApprovalDecision) => void;
  // The session's live flag. While true, the FINAL run's trailing assistant text is still
  // narration (status), not the answer — promoting it early made each line flash as a full
  // ASSISTANT bubble and then vanish into the group when the next tool call arrived
  // (owner report 2026-07-13). The answer bubble appears once, when the turn ends.
  running?: boolean;
  // Sub-threshold streamed text (streamGate mode "quiet") — handed to the live turn group.
  streamingText?: string;
  // The live turn's thinking (reasoning models). It shows above the live steps, not below them.
  liveReasoning?: string;
  // Re-run the failed turn (no new user message). Offered only on a retriable notice that
  // is the transcript tail of an idle session — anywhere else the error is history.
  onRetry?: () => void;
  // Continue an interrupted run. Offered only on the transcript's tail "Interrupted." notice of an
  // idle session, and only when the runtime said it can resume (`canResume`).
  canResume?: boolean;
  onResume?: () => void;
  // MEMORY-SPEC §5.1: undo a just-announced write. `previous` (set when the write was
  // an edit) is the text to restore; without it the memory is deleted.
  onUndoMemory?: (id: number, previous?: string) => void;
  // opencode-style revert: truncate from this user message onward + prefill the composer.
  onEditMessage?: (index: number) => void;
  // A provider failure offers a way out besides Retry: pick another model.
  onSwitchModel?: () => void;
  // Ask the agent to turn a finished, multi-step task into a reusable skill (the user reviews and
  // approves the text before anything is saved).
  onSaveAsSkill?: () => void;
  // Put back the earlier version the runtime kept when a file was replaced. Resolves to an error
  // message, or null when it worked.
  onRestoreVersion?: (backup: string, target: string) => Promise<string | null>;
  // Regenerate the last reply: revert to before the last user message and send it again.
  onRegenerate?: (index: number, attachments?: Attachment[]) => void;
  // Carry a message OUT of this conversation into the one the user is actually working in
  // (ChatGPT's "continue in the main thread"). A side discussion is where a plan gets
  // refined; the work still happens in the task conversation. The receiver decides how to
  // present the carried text (quoted, editable) — the transcript only hands it over.
  onSendToMain?: (text: string) => void;
  // Start a new conversation from the end of this answer (`index` is its stored message index).
  onBranch?: (index: number) => void;
  // Undo the files the last request wrote, as one (`runId` is its run). Resolves to what happened.
  onUndoFiles?: (runId: string) => Promise<UndoFilesResult>;
}


export function Transcript({ items, running, streamingText, liveReasoning, onRetry,onSwitchModel, onSaveAsSkill, onRestoreVersion, canResume, onResume, onUndoMemory, onEditMessage, onRegenerate, onSendToMain, onBranch, onUndoFiles }: Props) {
  const { t } = useI18n();
  const [activityMode, setActivityMode] = useState<ActivityMode>("concise");
  // A very long session keeps the DOM bounded: only the newest window of blocks renders and
  // earlier blocks are one click away. Indexes stay absolute so day dividers and step offsets
  // keep working exactly as before.
  const [earlierWindows, setEarlierWindows] = useState(0);
  const anchorRef = useRef<HTMLDivElement | null>(null);
  const [shouldRestoreAnchor, setRestoreAnchor] = useState(false);
  useLayoutEffect(() => {
    if (!shouldRestoreAnchor) return;
    anchorRef.current?.scrollIntoView?.({ block: "start" });
    setRestoreAnchor(false);
  }, [shouldRestoreAnchor, earlierWindows]);
  // §33 grouping: a turn = the maximal run of assistant/tool/resolved-approval items between
  // breakers (user, connector, notices, plan/dir requests…). Trailing assistant texts are the
  // ANSWER and render as bubbles after the group; interior assistant texts are narration and
  // stay inside. A run with no activity at all is just bubbles (unchanged chat behavior).
  const blocks: Array<{ turn: TurnItem[]; isLive?: boolean } | { item: Item; i: number }> = [];
  let run: TurnItem[] = [];
  const flush = (isLive = false) => {
    if (!run.length) return;
    const turn = [...run];
    run = [];
    const answers: AssistantItem[] = [];
    // A live run with tool activity keeps its trailing text inside as the status line;
    // a live run with NO activity is a plain streaming reply — bubbles, as ever.
    const keepTrailing = isLive && turn.some((it) => it.kind !== "assistant");
    if (!keepTrailing)
      while (turn.length && turn[turn.length - 1].kind === "assistant")
        answers.unshift(turn.pop() as AssistantItem);
    if (turn.some((it) => it.kind !== "assistant")) {
      blocks.push({ turn, isLive });
      answers.forEach((a) => blocks.push({ item: a, i: -1 }));
    } else {
      turn.forEach((t) => blocks.push({ item: t, i: -1 }));
      answers.forEach((a) => blocks.push({ item: a, i: -1 }));
    }
  };
  items.forEach((item, i) => {
    if (item.kind === "tool" || item.kind === "assistant" || (item.kind === "approval" && item.resolved))
      run.push(item);
    else if (
      // PENDING interactive items render elsewhere (approval/question → composer head) and
      // nothing here — if they broke the run, the trailing narration would flash into an
      // answer bubble exactly while the user is being asked to decide.
      (item.kind === "approval" || item.kind === "dirreq" || item.kind === "planreq" || item.kind === "question") &&
      !item.resolved
    ) {
      return;
    } else {
      flush();
      blocks.push({ item, i });
    }
  });
  flush(!!running);

  // One thinking disclosure per user message. A message's thinking can span several model calls
  // (tool steps, a retry after a dropped connection), and all of it belongs to that message, so it
  // is collected here and rendered once, under the user message that opened the span. Owner -1 is
  // a span before any user message.
  const spanThinking = new Map<number, string[]>();
  let spanOwner = -1;
  items.forEach((item, i) => {
    if (item.kind === "user") spanOwner = i;
    else if (item.kind === "assistant" && item.reasoning)
      spanThinking.set(spanOwner, [...(spanThinking.get(spanOwner) ?? []), item.reasoning]);
  });
  const liveOwner = spanOwner;
  const thinkingFor = (owner: number): { text: string; isLive: boolean } | null => {
    const parts = [...(spanThinking.get(owner) ?? [])];
    const isLive = !!running && owner === liveOwner && !!liveReasoning;
    if (isLive && liveReasoning) parts.push(liveReasoning);
    return parts.length ? { text: parts.join("\n\n"), isLive } : null;
  };

  const deliveredFiles = deliveredSinceUser(items);
  const stepsInLastRequest = stepsSinceUser(items);
  const lastTurnIndex = blocks.reduce((acc, b, i) => ("turn" in b ? i : acc), -1);
  // Regenerate is offered only on the final answer of an idle thread whose last user message is
  // a plain (non-skill) message with a raw index; anywhere else the reply is history.
  let lastUserPos = -1;
  let lastAnswerPos = -1;
  items.forEach((it, pos) => {
    if (it.kind === "user") lastUserPos = pos;
    else if (it.kind === "assistant" && it.text) lastAnswerPos = pos;
  });
  const lastUser = lastUserPos >= 0 ? (items[lastUserPos] as Extract<Item, { kind: "user" }>) : null;
  const canRegenerate =
    !running &&
    !!onRegenerate &&
    !!lastUser &&
    lastUser.index !== undefined &&
    !lastUser.text.startsWith("/") &&
    lastAnswerPos > lastUserPos;
  // A block holding one retriable warn notice (a failed provider attempt).
  const isErrNotice = (b: (typeof blocks)[number]): b is { item: Extract<Item, { kind: "notice" }>; i: number } =>
    "item" in b && b.item.kind === "notice" && b.item.tone === "warn" && !!b.item.retriable;
  // Day dividers (ChatGPT/Claude parity). A per-message clock time alone cannot tell a
  // reader whether a reply came this morning or three days ago, so the day is announced
  // once when it changes and left implicit inside the run.
  //
  // The day of an exchange is the day of the USER message that opened it — never the day
  // its answer happens to land on. A long turn that runs past midnight is still one
  // exchange, and splitting it with a divider would tell the reader two different stories
  // about one answer. Everything between two user messages therefore inherits the first
  // one's day.
  //
  // Days are compared as CALENDAR STRINGS, not as epoch-day integers: local midnight in a
  // non-UTC zone is not a multiple of 86.4M ms, so flooring loses the zone's offset and the
  // round trip lands on the previous date (UTC+8 showed "Oct 12" for Oct 13).
  const dayKey = (ts: number): string => {
    const d = new Date(ts * 1000);
    return `${d.getFullYear()}-${d.getMonth()}-${d.getDate()}`;
  };
  // Item variants that never carry a clock (tool rows, notices, connector cards) are
  // read through `unknown` — asking for a `ts` on a type that has no such field is a
  // weak-type error, not a bug.
  const itemDay = (item: unknown): string | null => {
    const ts = (item as { ts?: unknown } | null | undefined)?.ts;
    return typeof ts === "number" ? dayKey(ts) : null;
  };
  const blockDays = ((): (string | null)[] => {
    let openedBy: string | null = null;
    return blocks.map((b) => {
      if ("turn" in b) return openedBy ?? itemDay(b.turn[0]);
      if (b.item.kind === "user") {
        const own = itemDay(b.item);
        if (own !== null) openedBy = own;
        return own;
      }
      return openedBy ?? itemDay(b.item);
    });
  })();
  // Steps taken before each group in the same request, so a group split by a question keeps counting.
  const stepBases = ((): number[] => {
    let base = 0;
    return blocks.map((b) => {
      if ("turn" in b) {
        const at = base;
        base += buildRows(b.turn).filter((r) => r.type !== "narr").length;
        return at;
      }
      if (b.item.kind === "user") base = 0;
      return 0;
    });
  })();
  const dayLabel = (key: string): string => {
    const [y, m, d] = key.split("-").map(Number);
    const day = new Date(y, m, d);
    const today = new Date();
    today.setHours(0, 0, 0, 0);
    const gap = Math.round((today.getTime() - day.getTime()) / 86_400_000);
    if (gap <= 0) return t("transcript.dayToday", undefined, "Today");
    if (gap === 1) return t("transcript.dayYesterday", undefined, "Yesterday");
    return day.toLocaleDateString([], { year: "numeric", month: "short", day: "numeric" });
  };
  // Today is the default context of the screen, so it is never announced; only earlier days get a divider.
  const todayKey = dayKey(Date.now() / 1000);
  let lastDay: string | null = null;
  const windowSize = TRANSCRIPT_RENDER_WINDOW * (earlierWindows + 1);
  const firstRendered = Math.max(0, blocks.length - windowSize);
  return (
    <div className="transcript">
      {items.some((item) => item.kind === "tool") && (
        <div className="flex justify-end pb-2" data-testid="activity-modes">
          <div
            role="group"
            aria-label={t("transcript.activityModes", undefined, "Activity display")}
            className="inline-flex items-center gap-0.5 rounded-xl border border-line bg-surface-2 p-1"
          >
            {(["concise", "process", "detail"] as const).map((mode) => (
              <button
                key={mode}
                type="button"
                data-testid={`activity-mode-${mode}`}
                aria-pressed={activityMode === mode}
                className={
                  "rounded-lg px-2.5 py-1 text-[11.5px] transition-colors cursor-pointer " +
                  (activityMode === mode ? "bg-bg text-ink font-medium" : "text-muted hover:text-ink")
                }
                onClick={() => setActivityMode(mode)}
              >
                {t(`transcript.mode.${mode}`, undefined, mode)}
              </button>
            ))}
          </div>
        </div>
      )}
      {thinkingFor(-1) && <ThinkingBlock key={thinkingFor(-1)!.isLive ? "live" : "done"} text={thinkingFor(-1)!.text} isLive={thinkingFor(-1)!.isLive} />}
      {firstRendered > 0 && (
        <button
          type="button"
          className="self-center mb-2 rounded-full border border-line bg-panel px-3 py-1 text-[12px] text-muted hover:text-ink cursor-pointer"
          data-testid="transcript-show-earlier"
          onClick={() => {
            setRestoreAnchor(true);
            setEarlierWindows((count) => count + 1);
          }}
        >
          {t(
            "transcript.showEarlier",
            { n: firstRendered },
            `Show earlier content (${firstRendered})`,
          )}
        </button>
      )}
      <div ref={anchorRef} />
      {blocks.map((block, bi) => {
        if (bi < firstRendered) return null;
        const day = blockDays[bi];
        const showDivider = day !== null && day !== lastDay && day !== todayKey;
        if (day !== null) lastDay = day;
        const node = (() => {
        if ("turn" in block) {
          return (
            <Fragment key={`${bi}-${activityMode}`}>
              <TurnGroup
                items={block.turn}
                isLive={block.isLive}
                streamingText={block.isLive && bi === lastTurnIndex ? streamingText : undefined}
                stepOffset={stepBases[bi]}
                mode={activityMode}
              />
            </Fragment>
          );
        }
        const { item } = block;
        switch (item.kind) {
          case "connector":
            return <ConnectorMessageCard source={item.source} key={bi} />;
          case "user": {
            const thinking = thinkingFor(block.i);
            return (
              <Fragment key={bi}>
              <div className="group self-end max-w-[78%] flex flex-col items-end">
                  <div className="bubble-user px-3.5 py-2.5 rounded-[14px_14px_4px_14px] bg-surface-2 text-ink text-[14.5px] leading-relaxed whitespace-pre-wrap">
                    {item.attachments && item.attachments.length > 0 && (
                      <div className="bubble-attachments">
                        {item.attachments.map((a, i) =>
                          a.kind === "image" ? (
                            <img key={i} className="msg-img" src={a.data_url} alt={a.name} />
                          ) : (
                            <span key={i} className="msg-file inline-flex items-center gap-1.5"><Icon name="file" size={12} />{a.name}</span>
                          ),
                        )}
                      </div>
                    )}
                    <ClampedUserText text={item.text} />
                  </div>
                  {item.steer && (
                    <div className="mt-1 text-[11px] text-faint" data-testid="steer-receipt">
                      {t("transcript.steerAdded", undefined, "Added to the current task")}
                    </div>
                  )}
                  <BubbleMeta
                    text={item.text}
                    ts={item.ts}
                    align="right"
                    actions={
                      onEditMessage && item.index !== undefined ? (
                        /* Edit = revert + prefill: the thread truncates back to before this
                            message and the original text returns to the composer; re-send
                            produces a fresh answer to the edited content. */
                        <IconButton
                          className="flex items-center cursor-pointer hover:text-muted"
                          icon="pencil"
                          iconSize={11}
                          label={t("transcript.editMessage", undefined, "编辑消息")}
                          onClick={() => onEditMessage(item.index!)}
                        />
                      ) : undefined
                    }
                  />
              </div>
              {thinking && <ThinkingBlock key={thinking.isLive ? "live" : "done"} text={thinking.text} isLive={thinking.isLive} />}
              </Fragment>
            );
          }
          case "assistant":
            // Thinking-only item (stopped mid-reasoning): no bubble; its thinking shows under the message.
            if (!item.text && item.reasoning) return null;
            return (
              <div className="group bubble-assistant" key={bi}>
                {/* No "assistant" speaker label — mainstream chat UIs distinguish by
                    alignment alone, and the label read as a stray "Agent" tag. */}
                <Markdown text={item.text} />
                <BubbleMeta
                  text={item.text}
                  ts={item.ts}
                  align="left"
                  actions={
                    <>
                      {/* Carry the conclusion out of this side discussion into the task
                          conversation. Placed first: it is the action that starts real work,
                          while regenerate/copy are refinements of this reply. */}
                      {onSendToMain && (
                        <IconButton
                          className="flex items-center cursor-pointer hover:text-muted"
                          data-testid="bubble-send-to-main"
                          icon="sparkle"
                          iconSize={11}
                          label={t("transcript.sendToMain", undefined, "Bring to current task")}
                          onClick={() => onSendToMain(item.text)}
                        />
                      )}
                      {/* Only a stored answer can end a branch, and only while nothing is running:
                          the copy is made from what the runtime has saved. */}
                      {onBranch && !running && item.index !== undefined && (
                        <IconButton
                          className="flex items-center cursor-pointer hover:text-muted"
                          data-testid="bubble-branch"
                          icon="branch"
                          iconSize={11}
                          label={t("transcript.branch", undefined, "Branch in new conversation")}
                          onClick={() => onBranch(item.index!)}
                        />
                      )}
                      {canRegenerate && item === items[lastAnswerPos] ? (
                        <IconButton
                          className="flex items-center cursor-pointer hover:text-muted"
                          data-testid="bubble-regenerate"
                          icon="refresh"
                          iconSize={11}
                          label={t("transcript.regenerate", undefined, "Regenerate")}
                          onClick={() => onRegenerate!(lastUser!.index!, lastUser!.attachments)}
                        />
                      ) : null}
                    </>
                  }
                />
              </div>
            );
          case "dirreq":
            if (!item.resolved) return null;
            return (
              <div className="approval-inline" key={bi}>
                <span className={"status " + (item.resolved === "granted" ? "ok" : "denied")}>
                  {item.resolved === "granted" ? "✓" : "✕"}
                </span>
                <span>{item.resolved === "granted" ? t("transcript.grantedAccess", undefined, "Granted folder access") : t("transcript.declinedAccess", undefined, "Declined folder access")}</span>
                {item.path && <span className="dim">{item.path}</span>}
              </div>
            );
          case "planreq":
            if (!item.resolved) return null; // pending plan renders in the composer head
            return (
              <div className="bubble-assistant" key={bi}>
                <div className="who">{t("transcript.whoProposedPlan", undefined, "proposed plan")}</div>
                <Markdown text={item.plan} />
                <div className="approval-inline">
                  <span className={"status " + (item.resolved === "approved" ? "ok" : "denied")}>
                    {item.resolved === "approved" ? "✓" : "✕"}
                  </span>
                  <span>{item.resolved === "approved" ? t("transcript.planApproved", undefined, "Plan approved") : t("transcript.planFeedback", undefined, "Sent back with feedback")}</span>
                </div>
              </div>
            );
          case "notice": {
            // Provider errors MERGE (display-level only): N consecutive retriable warn
            // notices are N failed attempts (auto-retry or manual) and used to slice the
            // transcript into repeated large blocks. One notice + a retried-N suffix now;
            // every raw error stays in the item history/audit and the latest stays
            // expandable here. Merge runs break on any other block (user/turn/info…).
            if (item.tone === "warn" && item.retriable) {
              if (bi > 0 && isErrNotice(blocks[bi - 1])) return null; // absorbed above
              let end = bi;
              while (end + 1 < blocks.length && isErrNotice(blocks[end + 1])) end++;
              const last = blocks[end] as { item: Extract<Item, { kind: "notice" }>; i: number };
              const anchor = retryAnchor(items);
              const anchorInRun = anchor >= block.i && anchor <= last.i;
              return (
                <CollapsibleNotice
                  key={bi}
                  text={last.item.text}
                  providerError
                  repeatCount={end - bi + 1}
                  showRetry={anchorInRun && !running && !!onRetry}
                  retrying={anchorInRun && running}
                  onRetry={onRetry}
                  onSwitchModel={onSwitchModel}
                />
              );
            }
            // Errors/warnings get the view-then-collapse treatment (a raw API dump used
            // to sit expanded in the transcript forever).
            if (item.tone === "warn" && canResume && !running && onResume && block.i === interruptedAnchor(items)) {
              return (
                <div className="notice notice-event" key={bi}>
                  {localizeNoticeText(item.text, t)}
                  <button className="btn ml-2" data-testid="notice-resume" onClick={onResume}>
                    {t("transcript.resume", undefined, "Resume")}
                  </button>
                </div>
              );
            }
            if (item.tone === "warn") return <CollapsibleNotice key={bi} text={item.text} />;
            // Info notices are runtime events (model switch, compaction divider): quiet,
            // centered, compact — never chat-content weight.
            return (
              <div className="notice notice-event" key={bi}>
                {item.modelSwitchModel
                  ? t("transcript.modelSwitchedTo", { model: item.modelSwitchModel }, `Model switched to ${item.modelSwitchModel}`) +
                    (item.modelSwitchImageWarning
                      ? " — " + t("transcript.modelSwitchImageWarning", undefined, "earlier images can't be read by this model")
                      : "")
                  : localizeNoticeText(item.text, t)}
                {item.retriable && !running && onRetry && block.i === retryAnchor(items) && (
                  <button className="btn ml-2" data-testid="notice-retry" onClick={onRetry}>
                    {t("transcript.retry", undefined, "Retry")}
                  </button>
                )}
              </div>
            );
          }
          // §5.1 save notice: quiet, inline, and it STAYS — the user reads it in place
          // and can undo whenever they get to it.
          case "memory":
            return (
              <div
                className="notice flex items-center gap-2 text-left"
                data-testid="memory-notice"
                key={bi}
              >
                {item.undone ? (
                  <span data-testid="memory-notice-undone">
                    {item.previous ? t("transcript.memoryUndonePrevious", undefined, "Okay — put back the way it was.") : t("transcript.memoryUndoneNew", undefined, "Okay — forgotten.")}
                  </span>
                ) : (
                  <>
                    <span className="min-w-0">
                      <span className="font-medium">
                        {item.previous ? t("transcript.memoryUpdated", undefined, "I've updated what I remember") : t("transcript.memoryRemember", undefined, "I'll remember that")}
                      </span>
                      {item.text ? <span className="text-muted"> — {item.text}</span> : null}
                    </span>
                    {onUndoMemory && (
                      <button
                        className="btn ml-auto shrink-0"
                        data-testid="memory-notice-undo"
                        onClick={() => onUndoMemory(item.id, item.previous)}
                      >
                        {t("transcript.undo", undefined, "Undo")}
                      </button>
                    )}
                  </>
                )}
              </div>
            );
          case "memory_suggestion":
            return (
              <MemorySuggestion key={bi} candidateId={item.candidateId} text={item.text} quote={item.quote} />
            );
          default:
            return null;
        }
        })();
        if (!showDivider || !node) return node;
        return (
          <div key={bi} className="day-divider-wrap">
            <div className="day-divider" data-testid="day-divider">
              <span>{dayLabel(day!)}</span>
            </div>
            {node}
          </div>
        );
      })}
      {!running && (deliveredFiles.length > 0 || (onSaveAsSkill && stepsInLastRequest >= SKILL_MIN_STEPS)) && (
        <DeliveryCard
          files={deliveredFiles}
          onRestoreVersion={onRestoreVersion}
          onUndoAll={onUndoFiles && lastUser?.runId ? () => onUndoFiles(lastUser.runId!) : undefined}
          onSaveAsSkill={stepsInLastRequest >= SKILL_MIN_STEPS ? onSaveAsSkill : undefined}
        />
      )}
    </div>
  );
}

