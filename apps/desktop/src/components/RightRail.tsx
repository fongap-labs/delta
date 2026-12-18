import { useEffect, useRef, useState } from "react";
import {
  getArtifacts,
  revealArtifact,
  getApprovalRules,
  getSessionConnections,
  type ArtifactInfo,
} from "../api";
import { humanizeApprovalTitle } from "../humanize";
import type { Item, SessionUsage, TodoItem } from "../types";
import { ActivitySummary } from "./ActivitySummary";
import { AccessSection } from "./AccessSection";
import { ApprovalRulesList } from "./ApprovalRulesList";
import { useWorkspace } from "../workspaceContext";
import { ColumnResizer, RAIL_MIN_WIDTH } from "./ColumnResizer";
import { Icon } from "./Icon";
import { IconButton } from "./ui/IconButton";
import { DisclosureSection } from "./ui/DisclosureSection";
import { TitleText } from "./ApprovalCard";
import { useEgressLevel } from "./ApprovalModal";
import { useI18n } from "@delta/i18n/I18nContext";
import { OPEN_ARTIFACT_EVENT } from "./Markdown";
import { useArtifactPreview } from "./useArtifactPreview";
import { useArtifactInventory } from "../useArtifactInventory";
import { ArtifactInventorySummary, ArtifactReviewMark } from "./ArtifactInventorySummary";
import { useBulkIntegrity } from "../useArtifactBulkIntegrity";
import { ArtifactBulkIntegrity, ArtifactBulkMark } from "./ArtifactBulkIntegrity";
import { ArtifactViewer } from "./rightrail/ArtifactViewer";
import { formatBytes, formatTime } from "./rightrail/format";

type Panel = "progress" | "permissions" | "artifacts";
type ApprovalItem = Extract<Item, { kind: "approval" }>;

// Quiet file-type icons for the artifact list (the colored kind pills read as noisy).
function kindIcon(kind: string): "file" | "fileCode" | "image" | "table" {
  if (kind === "image") return "image";
  if (kind === "html" || kind === "code") return "fileCode";
  if (kind === "csv" || kind === "sheet") return "table";
  return "file"; // markdown, text, pdf, everything else
}

// Fallback kind for an artifact: link whose path isn't in the list (yet) — mirrors the
// server's extension mapping closely enough for the viewer to pick a renderer.
function kindFromPath(path: string): string {
  const ext = (path.split(".").pop() || "").toLowerCase();
  if (["png", "jpg", "jpeg", "gif", "svg", "webp"].includes(ext)) return "image";
  if (["html", "htm"].includes(ext)) return "html";
  if (ext === "md" || ext === "markdown") return "markdown";
  if (ext === "csv") return "csv";
  if (ext === "pdf") return "pdf";
  if (["py", "js", "ts", "tsx", "jsx", "json", "sh", "css"].includes(ext)) return "code";
  return "text";
}

interface Props {
  active: boolean;
  sessionId: string;
  refreshKey: number;
  toolNames: string[];
  todo: TodoItem[];
  running: boolean;
  /** Actual current-session events, used only for read-only activity stats. */
  items?: Item[];
  usage?: SessionUsage;
  // Fires when a full artifact preview opens/closes, so the app can auto-collapse the left nav
  // to give the preview (PDF/webpage/sheet) more room (#3).
  onPreviewChange?: (open: boolean) => void;
  // §32: the rail is the task's single progress, artifact, and access panel.
  showArtifacts?: boolean;
  branch?: string | null;
  scratchPrimary?: boolean;
  openAccessKey?: number;
  onOpenIntegrations?: () => void;
  // This session's approval items: the Permissions section lists their decisions.
  approvals?: Item[];
  // Drag handle on the rail's left edge. The parent owns the width (see ColumnResizer).
  onResize?: (width: number) => void;
  resizeMaxWidth?: () => number;
}

export function RightRail({
  active,
  sessionId,
  refreshKey,
  toolNames,
  todo,
  running,
  items = [],
  usage,
  onPreviewChange,
  showArtifacts = true,
  branch,
  scratchPrimary,
  openAccessKey = 0,
  onOpenIntegrations,
  approvals = [],
  onResize,
  resizeMaxWidth,
}: Props) {
  // What the user chose per section; `null` means "not chosen": a section with nothing in it
  // stays closed and opens by itself once it has content. A choice lasts for the conversation.
  const [chosen, setChosen] = useState<Record<Panel, boolean | null>>({
    progress: null,
    permissions: null,
    artifacts: null,
  });
  const [artifacts, setArtifacts] = useState<ArtifactInfo[]>([]);
  const [selected, setSelected] = useState<ArtifactInfo | null>(null);
  const [isAttentionOnly, setAttentionOnly] = useState(false);
  const [isArtifactListExpanded, setArtifactListExpanded] = useState(false);
  const { content, error: previewError, loading: previewLoading, reload: reloadPreview } = useArtifactPreview(sessionId, selected?.path);
  const { t } = useI18n();
  // How many things this session was allowed (rules the user granted, connectors switched on),
  // read here so a closed Permissions section can still tell whether it has anything to show.
  const [grantCount, setGrantCount] = useState(0);
  const hasContent: Record<Panel, boolean> = {
    progress: todo.length > 0 || running || toolNames.length > 0 || items.some((item) => item.kind === "tool") || !!usage && Object.keys(usage.byModel).length > 0,
    permissions: approvals.length > 0 || grantCount > 0,
    artifacts: artifacts.length > 0,
  };
  const open: Record<Panel, boolean> = {
    progress: chosen.progress ?? hasContent.progress,
    permissions: chosen.permissions ?? hasContent.permissions,
    artifacts: chosen.artifacts ?? hasContent.artifacts,
  };
  const toggle = (panel: Panel) => setChosen({ ...chosen, [panel]: !open[panel] });
  const inventory = useArtifactInventory(sessionId, artifacts, active && showArtifacts && open.artifacts && !selected);
  const reviewedArtifacts = inventory.phase === "loaded" && isAttentionOnly
    ? artifacts.filter((artifact) => inventory.review?.byPath[artifact.path] !== "passed") : artifacts;
  const displayedArtifacts = isArtifactListExpanded ? reviewedArtifacts : reviewedArtifacts.slice(0, 16);
  const bulk = useBulkIntegrity(sessionId, artifacts, active && showArtifacts && open.artifacts && !selected);
  const accessRef = useRef<HTMLDivElement>(null);
  const workspace = useWorkspace();

  // Deep link into Access (intro "Configure ›", onboarding "Start working"): open the Permissions
  // section, where Access lives, and bring it into view.
  useEffect(() => {
    if (!openAccessKey) return;
    setChosen((current) => ({ ...current, permissions: true }));
    const timer = setTimeout(() => accessRef.current?.scrollIntoView({ block: "nearest" }), 30);
    return () => clearTimeout(timer);
  }, [openAccessKey]);

  useEffect(() => {
    if (!active) return;
    let isCurrent = true;
    Promise.allSettled([getApprovalRules(sessionId, workspace ?? ""), getSessionConnections(sessionId)]).then(
      ([rules, connections]) => {
        if (!isCurrent) return;
        const ruleCount =
          rules.status === "fulfilled" ? (rules.value.session?.length ?? 0) + (rules.value.workspace?.length ?? 0) : 0;
        const connectorCount = connections.status === "fulfilled" ? (connections.value.connected?.length ?? 0) : 0;
        setGrantCount(ruleCount + connectorCount);
      },
    );
    return () => {
      isCurrent = false;
    };
  }, [active, sessionId, workspace, approvals.length]);

  const refreshArtifacts = () => getArtifacts(sessionId).then(setArtifacts).catch(() => setArtifacts([]));

  useEffect(() => {
    if (!active) return;
    if (showArtifacts) refreshArtifacts();
  }, [active, sessionId, refreshKey, showArtifacts]);

  // Switching conversations closes any open artifact — it belongs to the previous session's
  // workspace, which the new session can't (and shouldn't) read.
  useEffect(() => {
    setSelected(null);
    setAttentionOnly(false);
    setArtifactListExpanded(false);
    setChosen({ progress: null, permissions: null, artifacts: null });
  }, [sessionId]);

  // Notify the app when a preview opens/closes (drives the left-nav auto-collapse).
  useEffect(() => {
    onPreviewChange?.(!!selected);
  }, [!!selected, onPreviewChange]);

  const reloadSelected = reloadPreview;

  // §34 (UX-016): [Title](artifact:path) chips in the transcript open the viewer directly.
  // Resolve against the loaded list first; on a miss, refresh once (the file may be
  // seconds old), then fall back to a minimal record — readArtifact validates the path.
  useEffect(() => {
    if (!active) return;
    const minimal = (path: string): ArtifactInfo => ({
      path,
      name: path.split("/").pop() || path,
      kind: kindFromPath(path),
      size: 0,
      modified_at: 0,
    });
    const match = (list: ArtifactInfo[], path: string) =>
      list.find((a) => a.path === path || a.path.endsWith("/" + path) || a.name === path);
    const onOpen = (e: Event) => {
      const path = String((e as CustomEvent).detail?.path || "");
      if (!path) return;
      const found = match(artifacts, path);
      if (found) {
        setSelected(found);
        return;
      }
      getArtifacts(sessionId)
        .then((list) => {
          setArtifacts(list);
          setSelected(match(list, path) ?? minimal(path));
        })
        .catch(() => setSelected(minimal(path)));
    };
    window.addEventListener(OPEN_ARTIFACT_EVENT, onOpen);
    return () => window.removeEventListener(OPEN_ARTIFACT_EVENT, onOpen);
  }, [active, sessionId, artifacts]);

  if (!active) return null;

  return (
    <aside className={"right-rail" + (selected ? " artifact-mode" : "")}>
      {onResize && resizeMaxWidth && (
        <ColumnResizer
          edge="left"
          label={t("rail.resize", undefined, "Resize right panel")}
          minWidth={RAIL_MIN_WIDTH}
          maxWidth={resizeMaxWidth}
          onResize={onResize}
        />
      )}
      {selected ? (
        <ArtifactViewer
          sessionId={sessionId}
          artifact={selected}
          content={content}
          error={previewError}
          loading={previewLoading}
          onReload={reloadSelected}
          onBack={() => setSelected(null)}
          onOpenEntry={(path) =>
            setSelected({
              path,
              name: path.split("/").pop() || path,
              kind: kindFromPath(path),
              size: 0,
              modified_at: 0,
            })
          }
        />
      ) : (
        <>
          <DisclosureSection title={t("artifacts.progress")} isOpen={open.progress} onToggle={() => toggle("progress")}>
            <ProgressSummary running={running} toolNames={toolNames} todo={todo} items={items} usage={usage} />
          </DisclosureSection>

          <DisclosureSection title={t("rail.permissions")} isOpen={open.permissions} onToggle={() => toggle("permissions")}>
            <PermissionsSummary sessionId={sessionId} approvals={approvals as ApprovalItem[]} />
            <ApprovalRulesList sessionId={sessionId} workspace={workspace} refreshKey={approvals.length * 1000 + approvals.filter((item) => !(item as ApprovalItem).resolved).length} />
            {/* Access is part of the permissions: the sources and folders this session can touch.
                key: its data ownership resets with the conversation, like the old row did. */}
            <AccessSection
              key={sessionId}
              sectionRef={accessRef}
              sessionId={sessionId}
              branch={branch}
              scratchPrimary={scratchPrimary}
              onOpenIntegrations={onOpenIntegrations}
            />
          </DisclosureSection>

          {showArtifacts && (
          <DisclosureSection
            title={`${t("artifacts.title")}${artifacts.length ? ` (${artifacts.length})` : ""}`}
            isOpen={open.artifacts}
            onToggle={() => toggle("artifacts")}
            action={
              <>
                {artifacts.length > 0 && (
                  <IconButton icon="folder" iconSize={13} className="rail-mini-btn"
                    label={t("artifacts.showFolderTitle")}
                    onClick={(e) => { e.stopPropagation(); revealArtifact(sessionId, artifacts[0].path, "reveal"); }}
                  />
                )}
                <IconButton icon="refresh" iconSize={13} className="rail-mini-btn"
                  label={t("artifacts.refreshArtifacts")}
                  onClick={(e) => { e.stopPropagation(); refreshArtifacts(); }}
                />
              </>
            }
          >
            {artifacts.length === 0 ? (
              <div className="rail-muted">{t("artifacts.empty")}</div>
            ) : (
              <>
                <ArtifactInventorySummary
                  phase={inventory.phase}
                  review={inventory.review}
                  isAttentionOnly={isAttentionOnly}
                  onAttentionChange={(value) => { setAttentionOnly(value); setArtifactListExpanded(false); }}
                />
                <ArtifactBulkIntegrity phase={bulk.phase} checked={bulk.checked} total={bulk.total}
                  results={bulk.results} onStart={bulk.start} onStop={bulk.stop} />
                <div className="artifact-list">
                  {displayedArtifacts.map((a) => (
                    <button type="button" className="artifact-row ds-rail-item" key={a.path} onClick={() => setSelected(a)}>
                      <span className="artifact-ico" title={a.kind}>
                        <Icon name={kindIcon(a.kind)} size={17} />
                      </span>
                      <span className="artifact-name">
                        {a.name}
                        <span className="artifact-row-meta">{formatBytes(a.size)} · {formatTime(a.modified_at)}</span>
                      </span>
                      {bulk.results[a.path] ? <ArtifactBulkMark status={bulk.results[a.path]} />
                        : inventory.phase === "loaded" && inventory.review?.byPath[a.path] && (
                          <ArtifactReviewMark status={inventory.review.byPath[a.path]} />
                        )}
                      <span className="artifact-open">{t("common.open")}</span>
                    </button>
                  ))}
                  {reviewedArtifacts.length === 0 && (
                    <div className="rail-muted" data-testid="artifact-inventory-no-attention">
                      {t("artifacts.inventoryNoAttention", undefined, "No files need recorded-check review.")}
                    </div>
                  )}
                </div>
                {reviewedArtifacts.length > 16 && (
                  <button
                    type="button"
                    data-testid="artifact-inventory-expand"
                    className="w-full rounded-lg px-2 py-1.5 text-left text-[11.5px] text-muted hover:bg-surface-2"
                    onClick={() => setArtifactListExpanded((value) => !value)}
                  >
                    {isArtifactListExpanded
                      ? t("artifacts.inventoryLess", undefined, "Show fewer")
                      : t("artifacts.inventoryMore", { n: reviewedArtifacts.length - 16 }, "Show " + (reviewedArtifacts.length - 16) + " more")}
                  </button>
                )}
              </>
            )}
          </DisclosureSection>
          )}
        </>
      )}
    </aside>
  );
}

// One line per approval decision this session, plus the workspace egress level. A pending row
// jumps to the approval card. Reads only what the app already holds: no new API.
function PermissionsSummary({ sessionId, approvals }: { sessionId: string; approvals: ApprovalItem[] }) {
  const { t } = useI18n();
  const level = useEgressLevel(sessionId);

  const scrollToApproval = () => {
    const cards = document.querySelectorAll<HTMLElement>(".approval");
    cards[cards.length - 1]?.scrollIntoView?.({ block: "center", behavior: "smooth" });
  };

  return (
    <div className="space-y-1">
      <div className="flex items-center gap-2 px-1 py-1 text-[12.5px]" data-testid="rail-perm-egress">
        <Icon name="shield" size={14} className="shrink-0 text-muted" />
        <span className="flex-1 min-w-0 truncate">{t("rail.perm.egress")}</span>
        <span className="text-[10.5px] px-2 py-px rounded-full border border-line text-muted shrink-0">
          {level ? t(`egress.level.${level}`) : t("nav.trustUnset")}
        </span>
      </div>
      {approvals.length === 0 && <div className="rail-muted px-1">{t("rail.permissionsEmpty")}</div>}
      {approvals.map((item, index) => {
        const pending = !item.resolved;
        const revoked = item.resolved === "deny";
        const state = pending ? "pending" : revoked ? "revoked" : "granted";
        const icon = pending ? "hand" : revoked ? "cancelCircle" : "check";
        const chipText = pending ? t("rail.perm.pending") : revoked ? t("rail.perm.revoked") : t("rail.perm.session");
        const chipClass = {
          pending: "text-warn bg-warn-soft border-warn-line",
          revoked: "text-muted border-line",
          granted: "text-ok bg-ok-soft border-ok-line",
        }[state];
        const body = (
          <>
            <span className={"shrink-0 " + (pending ? "text-warn" : revoked ? "text-muted" : "text-ok")}>
              <Icon name={icon} size={14} />
            </span>
            <span className="flex-1 min-w-0 truncate text-[12.5px]">
              <TitleText line={humanizeApprovalTitle(item.name, item.args)} />
            </span>
            <span className={"text-[10.5px] px-2 py-px rounded-full border shrink-0 " + chipClass}>{chipText}</span>
          </>
        );
        return pending ? (
          <button
            key={index}
            className="flex w-full items-center gap-2 rounded-lg px-1 py-1 text-left hover:bg-bg"
            data-testid="rail-perm-row"
            data-state={state}
            onClick={scrollToApproval}
          >
            {body}
          </button>
        ) : (
          <div key={index} className="flex w-full items-center gap-2 px-1 py-1" data-testid="rail-perm-row" data-state={state}>
            {body}
          </div>
        );
      })}
    </div>
  );
}

function ProgressSummary({
  running, toolNames, todo, items, usage,
}: {
  running: boolean; toolNames: string[]; todo: TodoItem[]; items: Item[]; usage?: SessionUsage;
}) {
  return (
    <>
      <ActivitySummary items={items} usage={usage} />
      <PlanProgress running={running} toolNames={toolNames} todo={todo} />
    </>
  );
}

function PlanProgress({ running, toolNames, todo }: { running: boolean; toolNames: string[]; todo: TodoItem[] }) {
  const { t } = useI18n();
  if (todo.length) {
    // This is a completion ratio of known plan steps, not a task ETA.
    const done = todo.filter((item) => item.status === "done").length;
    const ratio = done / todo.length * 100;
    return (
      <div className="rail-todo-list">
        <div className="mb-3" data-testid="rail-plan-progress">
          <div className="mb-1.5 flex items-center justify-between gap-2 text-[11.5px] text-muted">
            <span>{t("artifacts.planStepsComplete", { done, total: todo.length }, done + "/" + todo.length + " plan steps completed")}</span>
            <span className="shrink-0 tabular-nums" aria-hidden="true">{Math.round(ratio)}%</span>
          </div>
          <div
            role="progressbar"
            aria-label={t("artifacts.planStepsProgress", undefined, "Plan steps completed")}
            aria-valuemin={0}
            aria-valuemax={todo.length}
            aria-valuenow={done}
            className="h-1.5 w-full overflow-hidden rounded-full bg-surface-2"
          >
            <div className="h-full rounded-full bg-primary transition-[width] duration-200" style={{ width: ratio + "%" }} />
          </div>
        </div>
        {todo.map((item, index) => (
          <div className={"rail-todo " + item.status} key={index}>
            {/* Shape + accessible name per state, never colour alone (visual system v1). */}
            <span className="rail-todo-mark" role="img" aria-label={t(`todo.status.${item.status}`, undefined, item.status)}>
              <Icon name={item.status === "done" ? "check" : item.status === "in_progress" ? "spinner" : "circle"} size={15} />
            </span>
            <span>{item.content}</span>
          </div>
        ))}
        {running && (
          <div className="rail-muted">
            {toolNames.length ? t("artifacts.toolCallsSoFar", { n: toolNames.length, s: toolNames.length === 1 ? "" : "s" }) : t("artifacts.working")}
          </div>
        )}
      </div>
    );
  }
  if (running) {
    return (
      <div className="rail-muted">
        {toolNames.length ? t("artifacts.workingWithCalls", { n: toolNames.length }) : t("artifacts.workingOnTaskPlain")}
      </div>
    );
  }
  return (
    <div className="rail-muted">
      {t("artifacts.progressHint")}
    </div>
  );
}
