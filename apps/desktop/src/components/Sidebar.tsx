import { useEffect, useState } from "react";
import { AUTOMATIONS_CHANGED, getAutomations, type Automation } from "../api";
import type { SessionInfo } from "../types";
import { ConnectorIcon } from "../features/connectors/ConnectorIcon";
import { Icon, type IconName } from "./Icon";
import { groupByDate, useProjects, type DateBucket } from "../sessionGroups";
import { useEscapeDismiss } from "../useEscapeDismiss";
import { SearchModal } from "./SearchModal";
import { ColumnResizer, SIDEBAR_MIN_WIDTH } from "./ColumnResizer";
import { useI18n } from "@delta/i18n/I18nContext";
import { Button } from "./ui/Button";
import { FieldInput } from "./ui/FieldInput";
import { IconButton } from "./ui/IconButton";

function AttnBadge({ n }: { n: number }) {
  const { t } = useI18n();
  if (!n) return null;
  return (
    <span
      className="text-[10px] font-semibold text-ink bg-faint/30 rounded-full px-1.5 leading-[15px] shrink-0"
      title={t("nav.attention", { n }, `${n} awaiting your attention`)}
    >
      {n > 99 ? "99+" : n}
    </span>
  );
}

function SidebarToolIcon({
  icon,
  label,
  active,
  onClick,
  badge,
  badgeTitle,
  testid,
}: {
  icon: IconName;
  label: string;
  active?: boolean;
  onClick: () => void;
  badge?: number | null;
  badgeTitle?: string;
  testid: string;
}) {
  return (
    <button
      className={
        "ds-icon-button tip tip-below tip-nowrap relative w-8 h-8 grid place-items-center rounded-lg text-muted transition-colors " +
        (active ? "bg-selected text-selected-ink" : "hover:bg-surface-2")
      }
      data-testid={testid}
      data-tip={label}
      aria-label={label}
      aria-pressed={active}
      onClick={onClick}
    >
      <Icon name={icon} size={16} />
      {badge ? (
        <span className="absolute top-0.5 right-0.5 leading-none" title={badgeTitle}>
          <AttnBadge n={badge} />
        </span>
      ) : null}
    </button>
  );
}

function UnseenBadge({ n, failed }: { n: number; failed?: boolean }) {
  const { t } = useI18n();
  if (!n) return null;
  return (
    <span
      className="text-[10px] font-semibold text-ink bg-faint/30 rounded-full px-1.5 leading-[15px] shrink-0"
      title={
        failed
          ? t("nav.unseenFailed", { n, s: n > 1 ? "s" : "" }, `${n} new run${n > 1 ? "s" : ""} — the latest failed`)
          : t("nav.unseen", { n, s: n > 1 ? "s" : "" }, `${n} new run${n > 1 ? "s" : ""}`)
      }
    >
      {n > 99 ? "99+" : n}
    </span>
  );
}

function LiveDot({ state }: { state?: "working" | "sleeping" | "idle" }) {
  const { t } = useI18n();
  if (state !== "working" && state !== "sleeping") return null;
  return state === "working" ? (
    // Running = a small primary dot; the sleeping state below stays a grey dot.
    <span className="w-1.5 h-1.5 rounded-full bg-primary shrink-0" role="img" aria-label={t("nav.working", undefined, "Working now")} title={t("nav.working", undefined, "Working now")} />
  ) : (
    <span className="w-1.5 h-1.5 rounded-full bg-faint/60 shrink-0" title={t("nav.sleeping", undefined, "Sleeping (will wake itself)")} />
  );
}

function OriginIcon({ session }: { session: SessionInfo }) {
  const { t } = useI18n();
  if (session.origin !== "slack") return null;
  return (
    <ConnectorIcon
      connector={{ logo: "slack", brand_color: "#611f69" }}
      size={12}
      title={session.origin_label || t("nav.fromSlack", undefined, "From Slack")}
    />
  );
}

function ConnectorDot({ subscriptions }: { subscriptions?: string[] }) {
  if (!subscriptions?.length) return null;
  return (
    <span
      className="w-1.5 h-1.5 rounded-full bg-faint shrink-0"
      data-brand={subscriptions[0]}
      title={subscriptions.join(", ")}
    />
  );
}

interface Props {
  sessions: SessionInfo[];
  activeSession: string;
  onSelectSession: (id: string, workspace: string) => void;
  onRenameSession: (id: string, title: string) => void;
  onDeleteSession: (id: string) => void;
  onArchiveSession: (id: string, archived: boolean) => void;
  onTogglePin: (id: string, pinned: boolean) => void;
  onSetReasoningEffort: (id: string, effort: string) => void;
  // Carry a whole side conversation's conclusion into the task conversation the user is
  // working in (ChatGPT's "continue in the main thread"). Takes the session id; the
  // receiver reads its latest answer and prefills the composer.
  onCarryToTask?: (id: string) => void;
  onManage: () => void;
  onOpenScheduled: () => void;
  onOpenAutomation: (id: string) => void;
  onOpenIntegrations: () => void;
  onOpenAudit: () => void;
  onOpenStatistics?: () => void;
  statisticsActive?: boolean;
  onOpenInbox: () => void;
  scheduledActive: boolean;
  integrationsActive: boolean;
  auditActive: boolean;
  inboxActive: boolean;
  conversationActive?: boolean;
  onNewSession?: () => void;
  collapsed?: boolean;
  onPeekLeave?: () => void;
  // Drag handle on the sidebar's right edge. The parent owns the width (see ColumnResizer).
  onResize?: (width: number) => void;
  resizeMaxWidth?: () => number;
}

export function Sidebar(props: Props) {
  const { t } = useI18n();
  const [isSearchOpen, setSearchOpen] = useState(false);
  const [automations, setAutomations] = useState<Automation[]>([]);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editValue, setEditValue] = useState("");
  const [rowMenuId, setRowMenuId] = useState<string | null>(null);
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const [isRecentExpanded, setRecentExpanded] = useState(false);
  const [shouldShowArchived, setShowArchived] = useState(false);
  // Projects: named groups of tasks, kept on this device (see sessionGroups.ts).
  const projectStore = useProjects();
  const [isCreatingProject, setCreatingProject] = useState(false);
  const [projectDraft, setProjectDraft] = useState("");
  // When set, the new project is filed with this task as soon as it is created (row menu path).
  const [pendingMoveId, setPendingMoveId] = useState<string | null>(null);
  const [editingProjectId, setEditingProjectId] = useState<string | null>(null);
  const [projectEditValue, setProjectEditValue] = useState("");
  const [confirmRemoveProjectId, setConfirmRemoveProjectId] = useState<string | null>(null);
  const [editingProjectInstructionsId, setEditingProjectInstructionsId] = useState<string | null>(null);
  const [projectInstructionsValue, setProjectInstructionsValue] = useState("");
  const [projectFileValue, setProjectFileValue] = useState("");
  // ⌘/Ctrl+K opens search from anywhere in the window.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && !e.shiftKey && !e.altKey && e.key.toLowerCase() === "k") {
        e.preventDefault();
        setSearchOpen(true);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  useEffect(() => {
    const load = () => getAutomations().then(setAutomations).catch(() => {});
    load();
    const timer = window.setInterval(load, 15_000);
    window.addEventListener(AUTOMATIONS_CHANGED, load);
    return () => {
      window.clearInterval(timer);
      window.removeEventListener(AUTOMATIONS_CHANGED, load);
    };
  }, []);

  const real = props.sessions.filter((session) => !session.session_id.startsWith("__"));
  const pinned = real.filter((session) => session.pinned && !session.archived);
  const byRecency = (a: SessionInfo, b: SessionInfo) => (b.updated_at || "").localeCompare(a.updated_at || "");
  // Pinned wins over a project; a task filed in a project leaves the date-grouped Recent list.
  const filed = (session: SessionInfo) => !!projectStore.assign[session.session_id];
  const recent = real.filter((session) => !session.pinned && !session.archived && !filed(session)).sort(byRecency);
  const inProject = (projectId: string) =>
    real
      .filter((session) => !session.pinned && !session.archived && projectStore.assign[session.session_id] === projectId)
      .sort(byRecency);
  const archived = real.filter((session) => session.archived);
  const totalAttention = real.reduce((sum, session) => sum + (session.attention || 0), 0);
  const recentLimit = 4;
  // Async because the project id comes from the runtime. The draft is cleared before awaiting so
  // the Enter handler and the unmount-triggered blur cannot create the project twice.
  const commitNewProject = async () => {
    const name = projectDraft.trim();
    const moveId = pendingMoveId;
    setCreatingProject(false);
    setProjectDraft("");
    setPendingMoveId(null);
    if (!name) return;
    const id = await projectStore.create(name);
    if (moveId) projectStore.move(moveId, id);
  };

  const closeRowMenu = () => {
    setRowMenuId(null);
    setConfirmDeleteId(null);
  };
  // Escape closes an open row menu, like a click outside it.
  useEscapeDismiss(rowMenuId !== null, closeRowMenu);

  const row = (session: SessionInfo) => {
    const title = session.title || t("nav.untitledTask", undefined, "New task");
    const active = session.session_id === props.activeSession;
    const editing = editingId === session.session_id;
    const menuOpen = rowMenuId === session.session_id;
    const commitRename = () => {
      const next = editValue.trim();
      if (next && next !== title) props.onRenameSession(session.session_id, next);
      setEditingId(null);
    };
    return (
      <div
        key={session.session_id}
        className={
          "ds-sidebar-session group w-full flex items-center gap-2.5 px-2 py-2 rounded-lg cursor-pointer text-left"
        }
        title={editing ? undefined : title}
        role="button"
        tabIndex={editing ? -1 : 0}
        aria-current={active ? "page" : undefined}
        onClick={() => !editing && props.onSelectSession(session.session_id, session.workspace)}
        onKeyDown={(event) => {
          if (editing || event.target !== event.currentTarget) return;
          if (event.key === "Enter" || event.key === " ") {
            event.preventDefault();
            props.onSelectSession(session.session_id, session.workspace);
          }
        }}
      >
        {editing ? (
          <FieldInput
            className="flex-1 min-w-0 px-1.5 py-0.5 text-[13px]"
            aria-label={`${t("common.rename", undefined, "Rename")}: ${title}`}
            value={editValue}
            autoFocus
            onClick={(event) => event.stopPropagation()}
            onChange={(event) => setEditValue(event.target.value)}
            onBlur={commitRename}
            onKeyDown={(event) => {
              event.stopPropagation();
              if (event.key === "Enter") commitRename();
              if (event.key === "Escape") setEditingId(null);
            }}
          />
        ) : (
          <>
            <span className="min-w-0 flex-1 block truncate text-[13px] font-medium">{title}</span>
            <span className={(menuOpen ? "hidden" : "flex") + " items-center gap-1.5 shrink-0 group-hover:hidden"}>
              <OriginIcon session={session} />
              <ConnectorDot subscriptions={session.subscriptions} />
              <LiveDot state={session.liveness} />
              <AttnBadge n={session.attention || 0} />
            </span>
            <span className={(menuOpen ? "flex" : "hidden group-hover:flex") + " items-center shrink-0"} onClick={(event) => event.stopPropagation()}>
              <button
                title={t("common.sessionActions", undefined, "Session actions")}
                aria-label={t("common.sessionActions", undefined, "Session actions")}
                aria-haspopup="menu"
                aria-expanded={menuOpen}
                data-testid="row-menu"
                className="w-5 h-5 grid place-items-center rounded hover:bg-bg text-faint hover:text-ink"
                onClick={() => menuOpen ? closeRowMenu() : setRowMenuId(session.session_id)}
              >
                <Icon name="moreHorizontal" size={14} className="rotate-90" />
              </button>
              {menuOpen && (
                <>
                  <div className="fixed inset-0 z-40" onClick={closeRowMenu} />
                  <div className="absolute z-50 mt-7 right-3 w-40 rounded-xl border border-line bg-panel shadow-xl py-1" role="menu">
                    <RowAction label={t("common.rename", undefined, "Rename")} icon="pencil" testid="row-menu-rename" onClick={() => {
                      closeRowMenu();
                      setEditingId(session.session_id);
                      setEditValue(title);
                    }} />
                    <RowAction label={session.pinned ? t("common.unpin", undefined, "Unpin") : t("common.pin", undefined, "Pin")} icon="pin" testid="row-menu-pin" onClick={() => {
                      closeRowMenu();
                      props.onTogglePin(session.session_id, !session.pinned);
                    }} />
                    <RowAction label={session.archived ? t("common.unarchive", undefined, "Unarchive") : t("common.archive", undefined, "Archive")} icon="archive" testid="row-menu-archive" onClick={() => {
                      closeRowMenu();
                      props.onArchiveSession(session.session_id, !session.archived);
                    }} />
                    {props.onCarryToTask && !active && (
                      /* Only for a conversation that is NOT already open: carrying the
                         current one into itself is a no-op the user would only see as noise. */
                      <RowAction label={t("nav.carryToTask", undefined, "Bring to current task")} icon="sparkle" testid="row-menu-carry" onClick={() => {
                        closeRowMenu();
                        props.onCarryToTask!(session.session_id);
                      }} />
                    )}
                    <div className="h-px bg-line my-1 mx-2" />
                    <div className="px-2.5 pt-1.5 pb-1 text-[10.5px] uppercase tracking-wide text-faint">
                      {t("nav.moveToProject", undefined, "Project")}
                    </div>
                    {projectStore.projects.map((p) => {
                      const current = projectStore.assign[session.session_id] === p.id;
                      return (
                        <button
                          key={p.id}
                          className="w-full flex items-center gap-2 px-2.5 py-1 text-[12.5px] text-left hover:bg-bg"
                          role="menuitemradio"
                          aria-checked={current}
                          data-testid={"row-menu-project-" + p.id}
                          onClick={() => {
                            closeRowMenu();
                            projectStore.move(session.session_id, current ? null : p.id);
                          }}
                        >
                          <span className="w-3.5 shrink-0 text-primary">{current ? "✓" : ""}</span>
                          <span className="flex-1 truncate">{p.name}</span>
                        </button>
                      );
                    })}
                    {projectStore.assign[session.session_id] && (
                      <button
                        className="w-full flex items-center gap-2 px-2.5 py-1 text-[12.5px] text-left hover:bg-bg text-muted"
                        role="menuitem"
                        data-testid="row-menu-no-project"
                        onClick={() => {
                          closeRowMenu();
                          projectStore.move(session.session_id, null);
                        }}
                      >
                        <span className="w-3.5 shrink-0" />
                        <span className="flex-1">{t("nav.noProject", undefined, "No project")}</span>
                      </button>
                    )}
                    <button
                      className="w-full flex items-center gap-2 px-2.5 py-1 text-[12.5px] text-left hover:bg-bg"
                      role="menuitem"
                      data-testid="row-menu-new-project"
                      onClick={() => {
                        closeRowMenu();
                        setPendingMoveId(session.session_id);
                        setProjectDraft("");
                        setCreatingProject(true);
                      }}
                    >
                      <Icon name="folderPlus" size={13} className="shrink-0 text-muted" />
                      <span className="flex-1">{t("nav.newProjectFromTask", undefined, "New project…")}</span>
                    </button>
                    <div className="h-px bg-line my-1 mx-2" />
                    <div className="px-2.5 pt-1.5 pb-1 text-[10.5px] uppercase tracking-wide text-faint">
                      {t("nav.reasoningDepth", undefined, "Reasoning depth")}
                    </div>
                    {(["auto", "low", "high", "max"] as const).map((level) => (
                      <button
                        key={level}
                        className="w-full flex items-center gap-2 px-2.5 py-1 text-[12.5px] text-left hover:bg-bg"
                        role="menuitemradio"
                        aria-checked={(session.reasoning_effort || "auto") === level}
                        onClick={() => {
                          closeRowMenu();
                          props.onSetReasoningEffort(session.session_id, level);
                        }}
                      >
                        <span className="w-3.5 shrink-0 text-primary">{(session.reasoning_effort || "auto") === level ? "✓" : ""}</span>
                        <span className="flex-1">{t(`nav.reasoning.${level}`, undefined, level === "auto" ? "Default" : level)}</span>
                      </button>
                    ))}
                    <div className="h-px bg-line my-1 mx-2" />
                    <button
                      className="w-full flex items-center gap-2 px-2.5 py-1.5 text-[12.5px] text-left text-danger hover:bg-bg"
                      data-testid="row-menu-delete"
                      role="menuitem"
                      onClick={() => {
                        if (confirmDeleteId === session.session_id) {
                          closeRowMenu();
                          props.onDeleteSession(session.session_id);
                        } else {
                          setConfirmDeleteId(session.session_id);
                        }
                      }}
                    >
                      <Icon name="trash" size={13} className="shrink-0" />
                      <span className="flex-1">{t("common.delete", undefined, "Delete")}{confirmDeleteId === session.session_id ? "?" : ""}</span>
                    </button>
                  </div>
                </>
              )}
            </span>
          </>
        )}
      </div>
    );
  };

  return (
    <div className="sidebar flex flex-col min-h-0 bg-panel border-r border-line" onMouseLeave={props.onPeekLeave}>
      {/* Top row: the tool buttons, spread evenly across the rail. The sidebar itself collapses from the left edge tab. */}
      <div className="brand px-3.5 pt-2.5 pb-3 flex items-center justify-between" data-tauri-drag-region>
        <SidebarToolIcon icon="inbox" label={t("nav.inbox", undefined, "Inbox")} active={props.inboxActive} onClick={props.onOpenInbox} badge={totalAttention || null} badgeTitle={totalAttention ? t("nav.inboxItemsNeedYou", { n: totalAttention }, `Inbox — ${totalAttention} items need you`) : undefined} testid="sidebar-footer-inbox" />
        <SidebarToolIcon icon="audit" label={t("nav.activity", undefined, "Activity")} active={props.auditActive} onClick={props.onOpenAudit} testid="sidebar-footer-activity" />
        {props.onOpenStatistics && (
          <SidebarToolIcon icon="table" label={t("nav.statistics", undefined, "Statistics")} active={props.statisticsActive} onClick={props.onOpenStatistics} testid="sidebar-footer-statistics" />
        )}
        <SidebarToolIcon icon="plug" label={t("nav.integrations", undefined, "Connectors")} active={props.integrationsActive} onClick={props.onOpenIntegrations} testid="sidebar-footer-integrations" />
        <SidebarToolIcon icon="gear" label={t("nav.settings", undefined, "Settings")} onClick={props.onManage} testid="sidebar-footer-settings" />
      </div>

      <nav className="px-2.5 space-y-0.5" aria-label={t("nav.primary")} data-testid="nav-primary">
        <NavItem icon="clock" label={t("nav.scheduled", undefined, "Scheduled tasks")} active={props.scheduledActive} onClick={props.onOpenScheduled} testid="nav-automations" />
        <NavItem icon="chat" label={t("nav.conversations", undefined, "Start chat")} active={props.conversationActive} onClick={() => props.onNewSession?.()} testid="nav-conversations" />
      </nav>

      <div className="px-3 pt-2">
        <button
          className="ds-search-trigger w-full h-9 flex items-center gap-2 px-2.5 rounded-lg text-[13px] text-muted"
          data-testid="nav-search"
          aria-label={t("common.search", undefined, "Search")}
          onClick={() => setSearchOpen(true)}
        >
          <Icon name="search" size={14} className="shrink-0" />
          <span className="flex-1 min-w-0 truncate text-left">{t("common.search", undefined, "Search")}</span>
          <kbd className="text-[10.5px] font-sans">⌘K</kbd>
        </button>
        {isSearchOpen && (
          <SearchModal
            sessions={props.sessions}
            workspace={props.sessions.find((s) => s.session_id === props.activeSession)?.workspace || undefined}
            onSelect={(id, workspace) => {
              setSearchOpen(false);
              props.onSelectSession(id, workspace);
            }}
            onClose={() => setSearchOpen(false)}
          />
        )}
      </div>

      <div className="flex-1 overflow-y-auto px-2.5 mt-3 pb-2">
        <div className="space-y-4">
          {pinned.length > 0 && <TaskBand title={t("common.pinned", undefined, "Pinned")}>{pinned.map(row)}</TaskBand>}
          {automations.length > 0 && (
            <TaskBand title={t("common.scheduled", undefined, "Scheduled")} testid="scheduled-band">
              {automations.map((automation) => (
                <button
                  key={automation.id}
                  className="w-full flex items-center gap-2 px-1.5 py-1 rounded-lg text-left hover:bg-bg"
                  data-testid={`scheduled-${automation.id}`}
                  title={automation.title}
                  onClick={() => props.onOpenAutomation(automation.id)}
                >
                  <div className="flex-1 min-w-0">
                    <div className="text-[13px] text-ink truncate">{automation.title}</div>
                    <div className="text-[11px] text-faint truncate">{automation.schedule}</div>
                  </div>
                  <UnseenBadge n={automation.unseen_runs || 0} failed={automation.unseen_failed} />
                </button>
              ))}
            </TaskBand>
          )}
          {(projectStore.projects.length > 0 || isCreatingProject) && (
            <TaskBand title={t("nav.projects", undefined, "Projects")} testid="projects-band">
              {isCreatingProject && (
                <FieldInput
                  className="w-full px-2 py-1.5 text-[13px]"
                  placeholder={t("nav.projectName", undefined, "Project name")}
                  aria-label={t("nav.projectName", undefined, "Project name")}
                  data-testid="new-project-input"
                  value={projectDraft}
                  autoFocus
                  onChange={(event) => setProjectDraft(event.target.value)}
                  onBlur={commitNewProject}
                  onKeyDown={(event) => {
                    event.stopPropagation();
                    if (event.key === "Enter") commitNewProject();
                    if (event.key === "Escape") {
                      setProjectDraft("");
                      setCreatingProject(false);
                      setPendingMoveId(null);
                    }
                  }}
                />
              )}
              {projectStore.projects.map((p) => {
                const members = inProject(p.id);
                const editingName = editingProjectId === p.id;
                const toggleLabel = p.collapsed
                  ? t("nav.expandProject", { name: p.name }, `Expand ${p.name}`)
                  : t("nav.collapseProject", { name: p.name }, `Collapse ${p.name}`);
                return (
                  <div key={p.id} data-testid={"project-" + p.id}>
                    <div className="group/proj flex items-center gap-1 rounded-lg hover:bg-bg">
                      {editingName ? (
                        <FieldInput
                          className="flex-1 min-w-0 mx-1 my-0.5 px-1.5 py-0.5 text-[13px]"
                          aria-label={`${t("common.rename", undefined, "Rename")}: ${p.name}`}
                          value={projectEditValue}
                          autoFocus
                          onChange={(event) => setProjectEditValue(event.target.value)}
                          onBlur={() => {
                            projectStore.rename(p.id, projectEditValue);
                            setEditingProjectId(null);
                          }}
                          onKeyDown={(event) => {
                            event.stopPropagation();
                            if (event.key === "Enter") {
                              projectStore.rename(p.id, projectEditValue);
                              setEditingProjectId(null);
                            }
                            if (event.key === "Escape") setEditingProjectId(null);
                          }}
                        />
                      ) : (
                        <Button
                          variant="ghost"
                          size="sm"
                          className="flex-1 min-w-0 justify-start gap-1.5 px-1.5 text-left text-[13px] font-medium"
                          aria-expanded={!p.collapsed}
                          aria-label={toggleLabel}
                          onClick={() => projectStore.toggle(p.id)}
                        >
                          <Icon name={p.collapsed ? "chevronRight" : "chevronDown"} size={13} className="shrink-0 text-faint" />
                          <Icon name="folder" size={14} className="shrink-0 text-muted" />
                          <span className="min-w-0 flex-1 truncate">{p.name}</span>
                          <span className="text-[11px] text-faint shrink-0">{members.length || ""}</span>
                        </Button>
                      )}
                      {!editingName && (
                        <span className="hidden group-hover/proj:flex group-focus-within/proj:flex items-center shrink-0 pr-1">
                          <IconButton
                            icon="pencil"
                            iconSize={12}
                            className="w-5 h-5 grid place-items-center rounded hover:bg-bg text-faint hover:text-ink"
                            label={`${t("common.rename", undefined, "Rename")}: ${p.name}`}
                            onClick={() => {
                              setEditingProjectId(p.id);
                              setProjectEditValue(p.name);
                            }}
                          />
                          <IconButton
                            icon="file"
                            iconSize={12}
                            className="w-5 h-5 grid place-items-center rounded hover:bg-bg text-faint hover:text-ink"
                            label={`${t("nav.projectInstructions", undefined, "Project instructions")}: ${p.name}`}
                            data-testid={"project-instructions-" + p.id}
                            onClick={() => {
                              setEditingProjectInstructionsId(p.id);
                              setProjectInstructionsValue(p.instructions ?? "");
                              setProjectFileValue("");
                            }}
                          />
                          <Button
                            variant="danger"
                            size="sm"
                            className={"min-h-5 h-5 rounded px-1 hover:bg-bg " + (confirmRemoveProjectId === p.id ? "text-[11px]" : "w-5")}
                            title={t("nav.removeProject", undefined, "Remove project")}
                            aria-label={`${confirmRemoveProjectId === p.id ? t("nav.removeProjectConfirm", undefined, "Remove? Tasks are kept.") : t("nav.removeProject", undefined, "Remove project")}: ${p.name}`}
                            data-testid={"project-remove-" + p.id}
                            onClick={() => {
                              if (confirmRemoveProjectId === p.id) {
                                setConfirmRemoveProjectId(null);
                                projectStore.remove(p.id);
                              } else setConfirmRemoveProjectId(p.id);
                            }}
                            onBlur={() => setConfirmRemoveProjectId(null)}
                          >
                            {confirmRemoveProjectId === p.id ? t("nav.removeProjectConfirm", undefined, "Remove? Tasks are kept.") : <Icon name="trash" size={12} />}
                          </Button>
                        </span>
                      )}
                    </div>
                    {editingProjectInstructionsId === p.id && (
                      <div className="px-2 pb-2 space-y-1.5">
                        <textarea
                          className="ds-field w-full text-[13px] min-h-20"
                          aria-label={t("nav.projectInstructions", undefined, "Project instructions")}
                          placeholder={t(
                            "nav.projectInstructionsPlaceholder",
                            undefined,
                            "Standing instructions added to every task in this project.",
                          )}
                          value={projectInstructionsValue}
                          onChange={(event) => setProjectInstructionsValue(event.target.value)}
                        />
                        <div className="flex flex-wrap gap-1">
                          {(p.files ?? []).map((file) => (
                            <span
                              key={file}
                              className="inline-flex items-center gap-1 rounded border border-line px-1.5 py-0.5 text-[11.5px]"
                            >
                              {file}
                              <IconButton
                                icon="trash"
                                iconSize={10}
                                className="w-4 h-4 grid place-items-center rounded hover:bg-bg text-faint"
                                label={`${t("common.remove")}: ${file}`}
                                onClick={() => projectStore.removeFile(p.id, file)}
                              />
                            </span>
                          ))}
                        </div>
                        <div className="flex gap-1.5">
                          <FieldInput
                            className="flex-1 text-[12px]"
                            aria-label={t("nav.projectFiles", undefined, "Project files")}
                            placeholder={t("nav.projectFilePlaceholder", undefined, "notes/brief.md")}
                            value={projectFileValue}
                            onChange={(event) => setProjectFileValue(event.target.value)}
                          />
                          <Button
                            size="sm"
                            disabled={!projectFileValue.trim()}
                            onClick={() => {
                              projectStore.addFile(p.id, projectFileValue);
                              setProjectFileValue("");
                            }}
                          >
                            {t("common.add")}
                          </Button>
                        </div>
                        <div className="flex justify-end gap-1.5">
                          <Button
                            size="sm"
                            onClick={() => {
                              projectStore.setInstructions(p.id, projectInstructionsValue);
                              setEditingProjectInstructionsId(null);
                            }}
                          >
                            {t("common.save")}
                          </Button>
                          <Button
                            variant="ghost"
                            size="sm"
                            onClick={() => setEditingProjectInstructionsId(null)}
                          >
                            {t("common.cancel")}
                          </Button>
                        </div>
                      </div>
                    )}
                    {!p.collapsed && (
                      <div className="space-y-0.5 pl-3">
                        {members.length === 0 ? (
                          <div className="px-2 py-1 text-[11.5px] text-faint leading-snug">{t("nav.projectEmpty", undefined, "Move a task here from its ⋯ menu.")}</div>
                        ) : (
                          members.map(row)
                        )}
                      </div>
                    )}
                  </div>
                );
              })}
            </TaskBand>
          )}
          <TaskBand
            title={t("nav.recent", undefined, "Recent")}
            testid="recent-header"
            action={
              <IconButton
                icon="folderPlus"
                iconSize={13}
                className="w-5 h-5 grid place-items-center rounded text-faint hover:text-ink hover:bg-bg"
                label={t("nav.newProject", undefined, "New project")}
                data-testid="new-project"
                onClick={() => {
                  setPendingMoveId(null);
                  setProjectDraft("");
                  setCreatingProject(true);
                }}
              />
            }
          >
            {recent.length === 0 ? (
              <div className="px-2 py-1.5 text-[12px] text-faint leading-snug">{t("nav.noConversations", undefined, "No conversations yet.")}</div>
            ) : (
              <>
                {/* Date groups (Today / Yesterday / Previous 7 days / Earlier) over the same glance cap. */}
                <div id="sidebar-recent-sessions">
                {groupByDate(isRecentExpanded ? recent : recent.slice(0, recentLimit)).map((g) => (
                  <div key={g.bucket} data-testid={"recent-group-" + g.bucket}>
                    <div className="px-2 pt-1.5 pb-0.5 text-[11px] text-faint">{t(("nav.group." + g.bucket) as `nav.group.${DateBucket}`)}</div>
                    <div className="space-y-0.5">{g.items.map(row)}</div>
                  </div>
                ))}
                </div>
                {recent.length > recentLimit && (
                  <Button variant="ghost" size="sm" className="w-full justify-start px-2 text-left"
                    aria-expanded={isRecentExpanded} aria-controls="sidebar-recent-sessions"
                    onClick={() => setRecentExpanded((value) => !value)}>
                    {isRecentExpanded
                      ? t("common.showLess", undefined, "Show less")
                      : t("nav.showMoreFlat", { n: recent.length - recentLimit }, `Show ${recent.length - recentLimit} more`)}
                  </Button>
                )}
              </>
            )}
          </TaskBand>
          {archived.length > 0 && (
            <div>
              <Button variant="ghost" size="sm" className="w-full justify-start gap-1.5 px-1.5 text-faint"
                aria-expanded={shouldShowArchived}
                aria-controls={shouldShowArchived ? "sidebar-archived-sessions" : undefined}
                onClick={() => setShowArchived((value) => !value)}>
                <Icon name={shouldShowArchived ? "chevronDown" : "chevronRight"} size={13} />
                {t("common.archived", undefined, "Archived")} ({archived.length})
              </Button>
              {shouldShowArchived && <div id="sidebar-archived-sessions" className="space-y-0.5 mt-0.5">{archived.map(row)}</div>}
            </div>
          )}
        </div>
      </div>

      {props.onResize && props.resizeMaxWidth && !props.collapsed && (
        <ColumnResizer
          edge="right"
          label={t("nav.resizeSidebar", undefined, "Resize left sidebar")}
          minWidth={SIDEBAR_MIN_WIDTH}
          maxWidth={props.resizeMaxWidth}
          onResize={props.onResize}
        />
      )}
    </div>
  );
}

function NavItem({
  icon,
  label,
  active,
  onClick,
  badge,
  testid,
}: {
  icon: IconName;
  label: string;
  active?: boolean;
  onClick: () => void;
  badge?: number;
  testid: string;
}) {
  return (
    <button
      className={
        "ds-nav-button "
      }
      data-testid={testid}
      aria-current={active ? "page" : undefined}
      onClick={onClick}
    >
      <Icon name={icon} size={15} className="shrink-0" />
      <span className="flex-1 min-w-0 truncate">{label}</span>
      {badge ? <AttnBadge n={badge} /> : null}
    </button>
  );
}

function TaskBand({ title, testid, action, children }: { title: string; testid?: string; action?: React.ReactNode; children: React.ReactNode }) {
  return (
    <div data-testid={testid}>
      <div className="relative px-1.5 text-[10.5px] uppercase tracking-[0.07em] text-faint font-semibold mb-1">
        {title}
        {action && <span className="absolute right-0 top-1/2 -translate-y-1/2 normal-case tracking-normal">{action}</span>}
      </div>
      <div className="space-y-0.5">{children}</div>
    </div>
  );
}

function RowAction({ label, icon, testid, onClick }: { label: string; icon: IconName; testid: string; onClick: () => void }) {
  return (
    <button className="w-full flex items-center gap-2 px-2.5 py-1.5 text-[12.5px] text-left hover:bg-bg" data-testid={testid} role="menuitem" onClick={onClick}>
      <Icon name={icon} size={13} className="shrink-0 text-muted" />
      <span className="flex-1">{label}</span>
    </button>
  );
}
