import { useRef, useState } from "react";

/// The turn's live streamed answer and reasoning text, mirrored in refs.
///
/// The WebSocket handler closure is built once per socket and cannot read fresh
/// state, so the refs are the live buffers at event time.
export function useLiveStream() {
  const [streaming, setStreamingState] = useState("");
  const streamingRef = useRef("");
  const setStreaming = (value: string | ((current: string) => string)) => {
    streamingRef.current = typeof value === "function" ? value(streamingRef.current) : value;
    setStreamingState(streamingRef.current);
  };

  // Folded onto the assistant item when the message finalizes; cleared on turn_start.
  const [reasoningStream, setReasoningStreamState] = useState("");
  const reasoningRef = useRef("");
  const setReasoningStream = (value: string) => {
    reasoningRef.current = value;
    setReasoningStreamState(value);
  };

  return {
    streaming,
    setStreaming,
    streamingRef,
    reasoningStream,
    setReasoningStream,
    reasoningRef,
  };
}
