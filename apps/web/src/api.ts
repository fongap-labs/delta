// Client for the headless HTTP control plane.
//
// `/control` is the same operation dispatcher the TCP channel uses, and
// `/events` is the SSE feed of Runtime event frames. The token is the only
// credential; nothing else is persisted.

import { parseSseChunk, type SseFrame } from "./sse";

export interface SessionInfo {
  session_id: string;
  title?: string;
  workspace?: string;
  updated_at?: string;
}

export interface InboxItem {
  id: string;
  session_id: string;
  kind: string;
  title: string;
  body: string;
  state: string;
  resolution: string | null;
}

export class HeadlessClient {
  readonly base: string;
  private readonly token: string;

  constructor(base: string, token: string) {
    this.base = base.replace(/\/+$/, "");
    this.token = token;
  }

  private headers(extra: Record<string, string> = {}): Record<string, string> {
    return { Authorization: `Bearer ${this.token}`, ...extra };
  }

  /** Send one operation and fail loudly on an HTTP or runtime error. */
  async control<T = Record<string, unknown>>(
    op: string,
    params: Record<string, unknown> = {},
  ): Promise<T> {
    const response = await fetch(`${this.base}/control`, {
      method: "POST",
      headers: this.headers({ "Content-Type": "application/json" }),
      body: JSON.stringify({ op, ...params }),
    });
    if (!response.ok) throw new Error(`control failed: HTTP ${response.status}`);
    const body = (await response.json()) as Record<string, unknown>;
    if (body && body.ok === false) {
      throw new Error(String(body.error ?? "the runtime refused the operation"));
    }
    return body as T;
  }

  /** Read `/events` until the stream ends or `signal` aborts. */
  async events(onFrame: (frame: SseFrame) => void, signal: AbortSignal): Promise<void> {
    const response = await fetch(`${this.base}/events`, {
      headers: this.headers(),
      signal,
    });
    if (!response.ok || !response.body) {
      throw new Error(`events failed: HTTP ${response.status}`);
    }
    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    let buffer = "";
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      const parsed = parseSseChunk(buffer);
      buffer = parsed.rest;
      for (const frame of parsed.frames) onFrame(frame);
    }
  }
}
