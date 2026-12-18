import { act, renderHook } from "@testing-library/react";
import { useRef, useState } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { getSessionMessages, type Session } from "../../api";
import type { Item } from "../../types";
import { useInterrupt } from "./useInterrupt";

vi.mock("../../api", () => ({ getSessionMessages: vi.fn() }));

const harness = () => {
  // Stable across renders, like the real refs and the live session object.
  const session = { interrupt: vi.fn() };
  const foreground = { current: "s1" };
  const stopped = { current: null as string | null };
  const onFailed = vi.fn();
  return () => {
    const [isStopping, setStopping] = useState(false);
    const [running, setRunning] = useState(true);
    const [items, setItems] = useState<Item[]>([]);
    const sessionRef = useRef<Session | null>(session as unknown as Session);
    const interrupt = useInterrupt({
      sessionId: "s1",
      sessionRef,
      foregroundSessionIdRef: foreground as never,
      stoppedByUserRef: stopped as never,
      isStopping,
      setStopping,
      setRunning,
      setItems,
      onFailed,
    });
    return { interrupt, isStopping, running, items, session, foreground, stopped, onFailed };
  };
};

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(getSessionMessages).mockResolvedValue([] as never);
});

describe("useInterrupt", () => {
  it("stays pending while the runtime is cancelling", async () => {
    const { result } = renderHook(harness());
    result.current.session.interrupt.mockResolvedValue({ ok: true, cancelled: true });
    await act(async () => result.current.interrupt());
    expect(result.current.isStopping).toBe(true);
    expect(result.current.stopped.current).toBe("s1");
    expect(getSessionMessages).not.toHaveBeenCalled();
  });

  it("settles from the stored thread when nothing was running", async () => {
    const { result } = renderHook(harness());
    result.current.session.interrupt.mockResolvedValue({ ok: true, cancelled: false });
    await act(async () => result.current.interrupt());
    expect(result.current.isStopping).toBe(false);
    expect(result.current.running).toBe(false);
    expect(getSessionMessages).toHaveBeenCalledWith("s1");
  });

  it("reports a failed stop instead of doing nothing", async () => {
    const { result } = renderHook(harness());
    result.current.session.interrupt.mockResolvedValue({ ok: false });
    await act(async () => result.current.interrupt());
    expect(result.current.isStopping).toBe(false);
    expect(result.current.onFailed).toHaveBeenCalled();
  });

  it("ignores a stop that lands after the user switched sessions", async () => {
    let resolve!: (value: unknown) => void;
    const { result } = renderHook(harness());
    result.current.session.interrupt.mockReturnValue(
      new Promise((done) => {
        resolve = done;
      }),
    );
    let pending!: Promise<void>;
    act(() => {
      pending = result.current.interrupt();
    });
    act(() => {
      result.current.foreground.current = "s2";
    });
    await act(async () => {
      resolve({ ok: false });
      await pending;
    });
    expect(result.current.onFailed).not.toHaveBeenCalled();
    expect(result.current.isStopping).toBe(true);
  });
});
