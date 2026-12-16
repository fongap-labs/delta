import type { Item } from "../../types";

// The transcript index whose notice gets the Retry button: the tail error notice, looking
// through info notices after it (model switches must not consume the retry — switching
// models and THEN retrying is the intended recovery path). -1 when the tail is anything else.
export function retryAnchor(items: Item[]): number {
  for (let i = items.length - 1; i >= 0; i--) {
    const it = items[i];
    if (it.kind !== "notice") return -1;
    if (it.retriable) return i;
    if (it.tone !== "info") return -1;
  }
  return -1;
}

// The transcript index of the tail "Interrupted." notice (looking through info notices after it), or
// -1 when the transcript ends in anything else. Only that notice can offer Resume.
export function interruptedAnchor(items: Item[]): number {
  for (let i = items.length - 1; i >= 0; i--) {
    const it = items[i];
    if (it.kind !== "notice") return -1;
    if (it.tone === "warn" && !it.retriable && it.text === "Interrupted.") return i;
    if (it.tone !== "info") return -1;
  }
  return -1;
}
