import { useCallback, useEffect, useRef, useState } from "react";
import { useViewport } from "./viewport";

const NAV_COLLAPSED_KEY = "delta:nav-collapsed:v1";
const NAV_WIDTH_KEY = "delta:nav-width:v1";
const RAIL_WIDTH_KEY = "delta:rail-width:v1";
const ARTIFACT_RAIL_WIDTH_KEY = "delta:artifact-rail-width:v1";
const DEFAULT_NAV_WIDTH = 264;
const DEFAULT_RAIL_WIDTH = 332;

// A stored column width in px, or null when the user has never dragged that column.
function readStoredWidth(key: string): number | null {
  try {
    const width = Number(localStorage.getItem(key));
    return Number.isFinite(width) && width > 0 ? width : null;
  } catch {
    return null;
  }
}

function storeWidth(key: string, width: number) {
  try { localStorage.setItem(key, String(Math.round(width))); } catch { /* best effort */ }
}

/// Column layout state for the shell: nav collapse/peek, side-column widths and the
/// artifact-preview auto-collapse. Persistence is per device and best effort.
export function useColumnLayout() {
  const [isRailHidden, setRailHidden] = useState(false);
  // Left-nav collapse (⌘B): when collapsed the sidebar leaves the grid so content reclaims the
  // width; hovering the left edge peeks it back as a floating overlay. Persisted per-device.
  const [navCollapsed, setNavCollapsed] = useState<boolean>(() => {
    try { return localStorage.getItem(NAV_COLLAPSED_KEY) === "1"; } catch { return false; }
  });
  const [isNavPeek, setNavPeek] = useState(false);
  // Column widths are set by dragging a column edge (or the arrow keys) and kept per device. Neither
  // side column has a fixed ceiling: CENTER_MIN_WIDTH is what limits how far they can grow.
  const [navWidth, setNavWidth] = useState(() => readStoredWidth(NAV_WIDTH_KEY) ?? DEFAULT_NAV_WIDTH);
  const [railWidth, setRailWidth] = useState(() => readStoredWidth(RAIL_WIDTH_KEY) ?? DEFAULT_RAIL_WIDTH);
  // The artifact reading panel keeps its own width; null means it has not been dragged yet.
  const [artifactRailWidth, setArtifactRailWidth] = useState<number | null>(() => readStoredWidth(ARTIFACT_RAIL_WIDTH_KEY));
  const [isArtifactOpen, setArtifactOpen] = useState(false);
  useEffect(() => storeWidth(NAV_WIDTH_KEY, navWidth), [navWidth]);
  useEffect(() => storeWidth(RAIL_WIDTH_KEY, railWidth), [railWidth]);
  useEffect(() => {
    if (artifactRailWidth !== null) storeWidth(ARTIFACT_RAIL_WIDTH_KEY, artifactRailWidth);
  }, [artifactRailWidth]);
  // While an artifact preview is open we auto-collapse the nav (#3). Remember the pre-preview
  // collapse state so we can restore it on close — unless the user re-opened the nav meanwhile.
  const navBeforePreview = useRef<boolean | null>(null);
  const setNavCollapsedPersist = useCallback((v: boolean) => {
    setNavCollapsed(v);
    try { localStorage.setItem(NAV_COLLAPSED_KEY, v ? "1" : "0"); } catch { /* best effort */ }
  }, []);
  const toggleNav = useCallback(() => {
    setNavPeek(false);
    navBeforePreview.current = null; // a manual toggle takes control from the artifact auto-collapse
    setNavCollapsedPersist(!navCollapsed);
  }, [navCollapsed, setNavCollapsedPersist]);
  // Responsive overlays close transiently: the stored preference is left alone.
  const closeNav = useCallback(() => {
    setNavPeek(false);
    setNavCollapsed(true);
  }, []);
  // #3: collapse the nav while a full artifact preview is open, restore it on close (unless the
  // user manually toggled meanwhile). The collapse is transient — it never overwrites the pref.
  const onArtifactPreview = useCallback((open: boolean) => {
    setArtifactOpen(open);
    if (open) {
      if (navBeforePreview.current === null) navBeforePreview.current = navCollapsed;
      setNavPeek(false);
      setNavCollapsed(true);
    } else if (navBeforePreview.current !== null) {
      setNavCollapsed(navBeforePreview.current);
      navBeforePreview.current = null;
    }
  }, [navCollapsed]);

  // A narrow shell uses the sidebar as an overlay: collapse it once when the
  // breakpoint is crossed, and restore it only if this effect did the collapse.
  // The change is transient and never overwrites the stored preference.
  const { isNarrow } = useViewport();
  const autoCollapsed = useRef(false);
  useEffect(() => {
    if (isNarrow) {
      setNavCollapsed((current) => {
        if (!current) autoCollapsed.current = true;
        return true;
      });
    } else if (autoCollapsed.current) {
      autoCollapsed.current = false;
      setNavCollapsed(false);
    }
  }, [isNarrow]);

  return {
    navCollapsed,
    isNavPeek,
    setNavPeek,
    navWidth,
    setNavWidth,
    railWidth,
    setRailWidth,
    artifactRailWidth,
    setArtifactRailWidth,
    isArtifactOpen,
    isRailHidden,
    setRailHidden,
    toggleNav,
    closeNav,
    onArtifactPreview,
  };
}
