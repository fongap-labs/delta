import type { PointerEvent } from "react";
import { useI18n } from "@delta/i18n/I18nContext";
import { Icon } from "../Icon";

// The glass topbar: the window drag surface, the new-session action that only
// exists while the sidebar is collapsed, and the session title. Model and mode
// controls stay in the composer.
export function MainTopbar({
  collapsed,
  title,
  hasSession,
  onNewSession,
  onDragStart,
}: {
  collapsed: boolean;
  title: string;
  hasSession: boolean;
  onNewSession: () => void;
  onDragStart: (event: PointerEvent) => void;
}) {
  const { t } = useI18n();
  return (
    <div className="main-topbar">
      {/* Left: the contextual cluster — [+ new session] — rendered ONLY while the sidebar is
          collapsed (§22; the expanded sidebar already owns that action). The sidebar toggle
          is the left edge tab. Clicks must not start a window drag. */}
      <div className="main-topbar-side" onPointerDown={onDragStart}>
        {collapsed && (
          <div
            className="flex items-center gap-1"
            data-testid="topbar-cluster"
            onPointerDown={(event) => event.stopPropagation()}
          >
            <button
              className="topbar-icon-btn"
              onClick={onNewSession}
              aria-label={t("nav.conversations")}
              title={t("nav.conversations")}
            >
              <Icon name="plus" size={16} />
            </button>
          </div>
        )}
        {/* §32: no session-settings row up here anymore — the §23 rest/hover/click glance
            machinery retired with the drawer. "What can this touch" lives permanently on
            the rail's Access section header; the panel toggle is the one entry. */}
      </div>
      {/* Center: the session title only. With the sidebar collapsed it remains the sole
          session identifier; model controls stay in the composer. */}
      <div className="main-title" onPointerDown={onDragStart}>
        <span
          className={"main-title-text" + (hasSession ? "" : " title-ghost")}
          title={title}
        >
          {title}
        </span>
      </div>
      {/* Right: empty drag surface. The side-panel toggle is the right edge tab (§32), the one
          entry; global search lives in the sidebar. Model and mode controls stay in the
          composer (§22). */}
      <div className="main-topbar-side main-topbar-actions" onPointerDown={onDragStart}></div>
    </div>
  );
}
