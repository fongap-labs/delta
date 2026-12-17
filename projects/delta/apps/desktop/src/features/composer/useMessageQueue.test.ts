import { act, renderHook } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { useMessageQueue } from "./useMessageQueue";

const setup = (isRunning = true) => {
  const send = vi.fn();
  let next = 0;
  const newId = () => `id-${++next}`;
  const view = renderHook(
    ({ running, session }: { running: boolean; session: string }) =>
      useMessageQueue({ sessionId: session, isRunning: running, send, newId }),
    { initialProps: { running: isRunning, session: "s1" } },
  );
  return { send, view };
};

describe("useMessageQueue", () => {
  it("drains one message per hand-over, in order", () => {
    const { send, view } = setup();
    act(() => {
      view.result.current.queueMessage("one");
      view.result.current.queueMessage("two");
    });
    expect(send).not.toHaveBeenCalled();
    expect(view.result.current.queue.map((item) => item.text)).toEqual(["one", "two"]);

    // The run ending alone does not send: the turn_done path asks for the hand-over.
    act(() => view.rerender({ running: false, session: "s1" }));
    expect(send).not.toHaveBeenCalled();

    act(() => view.result.current.drainQueue());
    expect(send.mock.calls.map(([text]) => text)).toEqual(["one"]);
    expect(view.result.current.queue.map((item) => item.text)).toEqual(["two"]);

    act(() => view.result.current.drainQueue());
    expect(send.mock.calls.map(([text]) => text)).toEqual(["one", "two"]);
    expect(view.result.current.queue).toEqual([]);
  });

  it("interjects selected messages in order, then the draft", () => {
    const { send, view } = setup();
    act(() => {
      view.result.current.queueMessage("keep");
      view.result.current.queueMessage("send");
    });
    const queued = view.result.current.queue;
    act(() => view.result.current.interjectQueued([queued[1].id], "draft"));
    expect(send.mock.calls.map(([text]) => text)).toEqual(["send", "draft"]);
    expect(view.result.current.queue.map((item) => item.text)).toEqual(["keep"]);
  });

  it("keeps queues per conversation and removes by id", () => {
    const { view } = setup();
    act(() => view.result.current.queueMessage("one"));
    const id = view.result.current.queue[0].id;

    act(() => view.rerender({ running: true, session: "s2" }));
    expect(view.result.current.queue).toEqual([]);

    act(() => view.rerender({ running: true, session: "s1" }));
    act(() => view.result.current.removeQueued(id));
    expect(view.result.current.queue).toEqual([]);
  });
});
