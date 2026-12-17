import { useEffect } from "react";

/// Calls `onDismiss` when Escape is pressed while `isActive`.
///
/// The listener only exists while an overlay is open, so Escape keeps its
/// normal meaning everywhere else.
export function useEscapeDismiss(isActive: boolean, onDismiss: () => void) {
  useEffect(() => {
    if (!isActive) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      event.preventDefault();
      onDismiss();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [isActive, onDismiss]);
}
