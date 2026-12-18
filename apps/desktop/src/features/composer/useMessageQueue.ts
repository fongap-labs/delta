import { useEffect, useState } from "react";

export interface QueuedMessage {
  id: string;
  text: string;
}

/// Messages typed during a run, per conversation. They wait for the run to end
/// unless the user interjects them, then drain in order.
export function useMessageQueue({
  sessionId,
  isRunning,
  send,
  newId,
}: {
  sessionId: string;
  isRunning: boolean;
  send: (text: string) => void;
  newId: () => string;
}) {
  const [queues, setQueues] = useState<Record<string, QueuedMessage[]>>({});
  const [drainQueueFor, setDrainQueueFor] = useState<string | null>(null);
  const queue = queues[sessionId] ?? [];

  const queueMessage = (text: string) =>
    setQueues((all) => ({
      ...all,
      [sessionId]: [...(all[sessionId] ?? []), { id: newId(), text }],
    }));

  const removeQueued = (id: string) =>
    setQueues((all) => ({
      ...all,
      [sessionId]: (all[sessionId] ?? []).filter((item) => item.id !== id),
    }));

  // Send queued messages now, in the order given, and then the draft. During a run each one
  // interjects into it; with no run it starts one.
  const interjectQueued = (ids: string[], draft?: string) => {
    const picked = ids.flatMap((id) => queue.find((item) => item.id === id) ?? []);
    setQueues((all) => ({
      ...all,
      [sessionId]: (all[sessionId] ?? []).filter((item) => !ids.includes(item.id)),
    }));
    for (const item of picked) send(item.text);
    if (draft) send(draft);
  };

  // A finished run hands over to the next queued message, unless the user
  // stopped it (then the queue stays for them to send, change or drop).
  useEffect(() => {
    if (!drainQueueFor) return;
    if (drainQueueFor !== sessionId) {
      setDrainQueueFor(null);
      return;
    }
    if (isRunning) return;
    const next = (queues[drainQueueFor] ?? [])[0];
    setDrainQueueFor(null);
    if (!next) return;
    setQueues((all) => ({
      ...all,
      [drainQueueFor]: (all[drainQueueFor] ?? []).filter((item) => item.id !== next.id),
    }));
    send(next.text);
  }, [drainQueueFor, sessionId, isRunning, queues, send]);

  return {
    queue,
    queueMessage,
    removeQueued,
    interjectQueued,
    drainQueue: () => setDrainQueueFor(sessionId),
  };
}
