import { useEffect, useState } from "react";

/**
 * Shell breakpoints, mirrored by the media queries in styles.css.
 *
 * - wide: three columns (nav, conversation, rail)
 * - compact (<= 1100px): the rail becomes an overlay
 * - narrow (<= 900px): the sidebar becomes an overlay
 * - phone (<= 640px): the rail is not offered at all
 */
export const SHELL_BREAKPOINTS = {
  compact: 1100,
  narrow: 900,
  phone: 640,
} as const;

export type ShellSize = "wide" | "compact" | "narrow" | "phone";

export function shellSizeForWidth(width: number): ShellSize {
  if (width <= SHELL_BREAKPOINTS.phone) return "phone";
  if (width <= SHELL_BREAKPOINTS.narrow) return "narrow";
  if (width <= SHELL_BREAKPOINTS.compact) return "compact";
  return "wide";
}

export interface Viewport {
  width: number;
  size: ShellSize;
  isCompact: boolean;
  isNarrow: boolean;
  isPhone: boolean;
}

/// The current window size. Resize is the only source; no layout is decided here.
export function useViewport(): Viewport {
  const [width, setWidth] = useState(() =>
    typeof window === "undefined" ? 1280 : window.innerWidth,
  );
  useEffect(() => {
    const onResize = () => setWidth(window.innerWidth);
    window.addEventListener("resize", onResize);
    return () => window.removeEventListener("resize", onResize);
  }, []);
  const size = shellSizeForWidth(width);
  return {
    width,
    size,
    isCompact: size !== "wide",
    isNarrow: size === "narrow" || size === "phone",
    isPhone: size === "phone",
  };
}
