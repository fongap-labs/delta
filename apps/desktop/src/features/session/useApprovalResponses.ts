import type { Dispatch, RefObject, SetStateAction } from "react";
import type { Session } from "../../api";
import {
  resolveDirRequest,
  resolveLastApproval,
  resolveLastPlan,
  resolveLastQuestion,
} from "../../pendingRequests";
import type { ApprovalDecision, Item } from "../../types";

/// Answering the runtime's prompts (approval, plan, directory, question).
///
/// Each answer is applied to the transcript first (the prompt disappears at
/// once), then sent to the live session. The parked Inbox mirror is dropped
/// optimistically; its poll restores anything still pending.
export function useApprovalResponses({
  items,
  sessionId,
  sessionRef,
  setItems,
  setApprovalLog,
  dropSessionInbox,
  setMode,
}: {
  items: Item[];
  sessionId: string;
  sessionRef: RefObject<Session | null>;
  setItems: Dispatch<SetStateAction<Item[]>>;
  setApprovalLog: Dispatch<SetStateAction<Record<string, Item[]>>>;
  dropSessionInbox: (kind: string) => void;
  setMode: (mode: string) => void;
}) {
  const approve = (decision: ApprovalDecision) => {
    const decided = [...items]
      .reverse()
      .find((item) => item.kind === "approval" && !item.resolved);
    if (decided?.kind === "approval") {
      const record: Item = { ...decided, resolved: decision };
      setApprovalLog((log) => ({
        ...log,
        [sessionId]: [...(log[sessionId] ?? []), record],
      }));
    }
    setItems((previous) => resolveLastApproval(previous, decision));
    dropSessionInbox("approval");
    sessionRef.current?.approve(decision);
  };

  const respondPlan = (isApproved: boolean, mode?: string, feedback?: string) => {
    setItems((previous) => resolveLastPlan(previous, isApproved ? "approved" : "rejected"));
    dropSessionInbox("plan");
    sessionRef.current?.respondPlan(isApproved, mode, feedback);
    if (isApproved && mode) setMode(mode); // the server flips the live engine to this mode
  };

  const respondDirectory = (isGranted: boolean, path?: string, isWritable?: boolean) => {
    setItems((previous) => resolveDirRequest(previous, isGranted ? "granted" : "denied"));
    dropSessionInbox("directory");
    sessionRef.current?.respondDirectory(isGranted, path, isWritable);
  };

  const answerQuestion = (answer: string) => {
    setItems((previous) => resolveLastQuestion(previous, answer));
    dropSessionInbox("question");
    sessionRef.current?.respondQuestion(answer);
  };

  return { approve, respondPlan, respondDirectory, answerQuestion };
}
