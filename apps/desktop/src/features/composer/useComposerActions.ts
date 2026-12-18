import { useState, type Dispatch, type RefObject, type SetStateAction } from "react";
import type { Session } from "../../api";
import type { Attachment, Item } from "../../types";

export interface ComposerPrefill {
  text: string;
  attachments?: Attachment[];
  nonce: number;
}

/// Sending a turn and prefilling the composer.
///
/// `send` mirrors the user's message into the transcript at once, hands the
/// turn to the live session and re-engages stream-following. A prefill replaces
/// the draft (its nonce lets the composer notice a repeated identical text).
export function useComposerActions({
  model,
  sessionRef,
  isRunningRef,
  stoppedByUserRef,
  followLatest,
  setItems,
  setComposerNotice,
}: {
  model: string;
  sessionRef: RefObject<Session | null>;
  isRunningRef: RefObject<boolean>;
  stoppedByUserRef: RefObject<string | null>;
  followLatest: () => void;
  setItems: Dispatch<SetStateAction<Item[]>>;
  setComposerNotice: Dispatch<SetStateAction<string | null>>;
}) {
  const [composerPrefill, setComposerPrefill] = useState<ComposerPrefill>();

  const send = (text: string, attachments?: Attachment[], skill?: string) => {
    stoppedByUserRef.current = null;
    setComposerNotice(null);
    // Show the force-run text in the server's display format to deduplicate turn_start.
    const shown = skill ? `/${skill}${text ? ` ${text}` : ""}` : text;
    setItems((previous) => [
      ...previous,
      {
        kind: "user",
        text: shown,
        attachments,
        ts: Date.now() / 1000,
        ...(isRunningRef.current ? { steer: true } : {}),
      },
    ]);
    // The visible model rides along with the message (single source of truth per turn).
    sessionRef.current?.userMessage(text, attachments, model, skill);
    followLatest(); // sending always re-engages stream-following, wherever the user had scrolled
  };

  const prefillComposer = (text: string, attachments?: Attachment[]) =>
    setComposerPrefill((previous) => ({
      text,
      attachments,
      nonce: (previous?.nonce ?? 0) + 1,
    }));

  return { composerPrefill, send, prefillComposer };
}
