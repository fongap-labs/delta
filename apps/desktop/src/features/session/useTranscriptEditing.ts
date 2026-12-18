import type { Dispatch, RefObject, SetStateAction } from "react";
import {
  branchSession,
  getSessionMessages,
  restoreFileVersion,
  revertSession,
  undoRunFiles,
} from "../../api";
import { nextBranchTitle } from "../../branchTitle";
import { itemsFromMessages } from "../../itemsFromMessages";
import type { TranslationKey } from "@delta/i18n/en";
import type { Attachment, Item, SessionInfo, UndoFilesResult } from "../../types";

/// Editing the thread: revert-and-edit, regenerate, branch, and the file undo
/// actions that follow a run. Everything checks the foreground session before
/// writing, since a revert can outlive the view that asked for it.
export function useTranscriptEditing({
  sessionId,
  isRunning,
  isRunningRef,
  foregroundSessionIdRef,
  interrupt,
  prefillComposer,
  setItems,
  send,
  sessions,
  tr,
  refreshSessions,
  selectSession,
  refreshArtifacts,
}: {
  sessionId: string;
  isRunning: boolean;
  isRunningRef: RefObject<boolean>;
  foregroundSessionIdRef: RefObject<string>;
  interrupt: () => Promise<void>;
  prefillComposer: (text: string, attachments?: Attachment[]) => void;
  setItems: Dispatch<SetStateAction<Item[]>>;
  send: (text: string, attachments?: Attachment[], skill?: string) => void;
  sessions: SessionInfo[];
  tr: (key: TranslationKey, vars?: Record<string, string | number>) => string;
  refreshSessions: () => void;
  selectSession: (id: string, ws: string) => Promise<void>;
  refreshArtifacts: () => void;
}) {
  // opencode-style revert: truncate the conversation from this user message onward,
  // then prefill the composer with the original text for editing & re-send.
  const editMessage = async (index: number) => {
    if (!sessionId) return;
    const targetSessionId = sessionId;
    // A run in progress owns the thread: editing means stopping it first, and only a stopped
    // run can be cut back.
    if (isRunningRef.current) {
      await interrupt();
      for (let waited = 0; isRunningRef.current && waited < 5000; waited += 100) {
        await new Promise((resolve) => setTimeout(resolve, 100));
      }
      if (isRunningRef.current || foregroundSessionIdRef.current !== targetSessionId) return;
    }
    const result = await revertSession(sessionId, index).catch(
      (): { ok: false; error: string; text?: string } => ({ ok: false, error: "unreachable" }),
    );
    if (!result.ok || foregroundSessionIdRef.current !== targetSessionId) return;
    if (result.text) prefillComposer(result.text);
    const messages = await getSessionMessages(targetSessionId);
    if (foregroundSessionIdRef.current === targetSessionId) {
      setItems(itemsFromMessages(messages));
    }
  };

  // Regenerate the last reply: the same revert as Edit (the thread is cut back to before the
  // user message), then the original text is sent again with its attachments, so the runtime
  // produces a fresh answer through the normal run path. No new runtime semantics.
  const regenerateReply = async (index: number, attachments?: Attachment[]) => {
    if (!sessionId || isRunning) return;
    const targetSessionId = sessionId;
    const result = await revertSession(sessionId, index).catch(
      (): { ok: false; error: string; text?: string } => ({ ok: false, error: "unreachable" }),
    );
    if (!result.ok || !result.text || foregroundSessionIdRef.current !== targetSessionId) return;
    const messages = await getSessionMessages(targetSessionId);
    if (foregroundSessionIdRef.current !== targetSessionId) return;
    setItems(itemsFromMessages(messages));
    send(result.text, attachments);
  };

  // Branch in a new conversation: copy this thread up to the chosen answer into a new session and
  // open it. The original is left as it was; the branch shares its workspace and model.
  const branchFromAnswer = async (index: number) => {
    if (!sessionId || isRunning) return;
    const sourceId = sessionId;
    const sourceTitle =
      sessions.find((session) => session.session_id === sourceId)?.title || tr("nav.newSession");
    const branchTitle = nextBranchTitle(
      sourceTitle,
      sessions.map((session) => session.title || ""),
      (title, n) => tr("transcript.branchTitle", { title, n }),
    );
    const result = await branchSession(sourceId, index, branchTitle).catch(
      (): { ok: false; error: string; session_id?: string; workspace?: string } => ({
        ok: false,
        error: "unreachable",
      }),
    );
    if (foregroundSessionIdRef.current !== sourceId) return;
    if (!result.ok || !result.session_id) {
      setItems((previous) => [
        ...previous,
        {
          kind: "notice",
          tone: "warn",
          text: tr("transcript.branchFailed", { error: result.error || "unknown" }),
        },
      ]);
      return;
    }
    refreshSessions();
    await selectSession(result.session_id, result.workspace ?? "");
  };

  // Undo the files the last request wrote as one. The files change on disk, so the artifact list
  // is read again.
  const undoFiles = async (runId: string): Promise<UndoFilesResult> => {
    const result = await undoRunFiles(sessionId, runId).catch(
      (): UndoFilesResult => ({ ok: false, error: "unreachable" }),
    );
    refreshArtifacts();
    return result;
  };

  // Put back the version of a file the agent replaced; null when it worked, else the reason.
  const restoreVersion = async (backup: string, target: string): Promise<string | null> => {
    const result = await restoreFileVersion(sessionId, backup, target).catch(
      (): { ok: false; error: string } => ({ ok: false, error: "unreachable" }),
    );
    if (!result.ok) return result.error || tr("transcript.restoreFailed");
    refreshArtifacts();
    return null;
  };

  return { editMessage, regenerateReply, branchFromAnswer, undoFiles, restoreVersion };
}
