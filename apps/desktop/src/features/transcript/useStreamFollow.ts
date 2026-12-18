import { useEffect, useRef, useState } from "react";
import type { Item } from "../../types";

/// Stream-following (FB-004): auto-scroll only while the user is AT the bottom, so scrolling
/// up to read during a streaming turn sticks.
///
/// `atBottomRef` is the live truth (per scroll event, no re-render); `isFollowing` mirrors it
/// into state for the jump-to-latest pill. Programmatic smooth-scrolls fire scroll events of
/// their own — while one is in flight (`autoScrollingRef`) they must not read as "the user
/// scrolled up", or every stream tick would disengage its OWN follow. The animation only moves
/// down, so a decreasing scrollTop mid-flight can only be the user taking over.
export function useStreamFollow(sessionId: string, items: Item[], streaming: string) {
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const atBottomRef = useRef(true);
  const autoScrollingRef = useRef(false);
  const lastScrollTopRef = useRef(0);
  const [isFollowing, setFollowing] = useState(true);

  const scrollToBottom = () => {
    const el = scrollRef.current;
    if (!el) return;
    autoScrollingRef.current = true;
    el.scrollTo({ top: el.scrollHeight, behavior: "smooth" });
  };
  const followLatest = () => {
    atBottomRef.current = true;
    setFollowing(true);
    scrollToBottom();
  };
  const handleScroll = () => {
    const el = scrollRef.current;
    if (!el) return;
    const top = el.scrollTop;
    const atBottom = el.scrollHeight - top - el.clientHeight < 48;
    if (autoScrollingRef.current) {
      if (atBottom) autoScrollingRef.current = false; // landed
      else if (top >= lastScrollTopRef.current) {
        lastScrollTopRef.current = top; // still animating down — not the user
        return;
      } else autoScrollingRef.current = false; // moved UP mid-flight — user takeover
    }
    lastScrollTopRef.current = top;
    atBottomRef.current = atBottom;
    setFollowing(atBottom);
  };

  // A different session is a fresh viewport — never inherit a scrolled-up state. Declared
  // BEFORE the auto-scroll effect: when a session switch and its hydrated items land in one
  // commit, the reset must run first or the stale ref would skip the initial bottom-scroll.
  useEffect(() => {
    atBottomRef.current = true;
    setFollowing(true);
  }, [sessionId]);
  useEffect(() => {
    if (atBottomRef.current) scrollToBottom();
  }, [items, streaming]);

  return { scrollRef, isFollowing, followLatest, handleScroll };
}
