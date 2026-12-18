import { act, renderHook, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { getResumable } from "../../api";
import type { Item } from "../../types";
import { useResumableRun } from "./useResumableRun";

vi.mock("../../api", () => ({ getResumable: vi.fn() }));
vi.mock("../../components/Transcript", () => ({ interruptedAnchor: vi.fn(() => 0) }));

const setup = (isRunning = false) => {
  const session = { resume: vi.fn() };
  const setRunning = vi.fn();
  const view = renderHook(() =>
    useResumableRun({
      sessionId: "s1",
      isRunning,
      items: [] as Item[],
      sessionRef: { current: session } as unknown as never,
      setRunning,
    }),
  );
  return { session, setRunning, view };
};

beforeEach(() => vi.clearAllMocks());

describe("useResumableRun", () => {
  it("offers resume when the interrupted run is resumable", async () => {
    vi.mocked(getResumable).mockResolvedValue(true);
    const { view } = setup();
    await waitFor(() => expect(view.result.current.canResume).toBe(true));
    expect(getResumable).toHaveBeenCalledWith("s1");
  });

  it("does not ask while a turn is running", async () => {
    setup(true);
    await new Promise((done) => setTimeout(done, 0));
    expect(getResumable).not.toHaveBeenCalled();
  });

  it("resumes once and hides the offer", async () => {
    vi.mocked(getResumable).mockResolvedValue(true);
    const { session, setRunning, view } = setup();
    await waitFor(() => expect(view.result.current.canResume).toBe(true));
    act(() => view.result.current.resume());
    expect(session.resume).toHaveBeenCalled();
    expect(setRunning).toHaveBeenCalledWith(true);
    expect(view.result.current.canResume).toBe(false);
  });
});
