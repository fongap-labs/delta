import { useCallback, useEffect, useState } from "react";
import { HeadlessClient, type InboxItem, type SessionInfo } from "./api";

interface Line {
  sessionId: string;
  text: string;
}

// One SSE frame as a readable line. Known text fields are shown as text; any
// other event only shows its type so the transcript stays short.
function frameLine(data: string): Line {
  try {
    const frame = JSON.parse(data) as {
      type?: string;
      sessionId?: string;
      payload?: Record<string, unknown>;
    };
    const payload = frame.payload ?? {};
    const text =
      typeof payload.text === "string"
        ? payload.text
        : typeof payload.delta === "string"
          ? payload.delta
          : "";
    return { sessionId: frame.sessionId ?? "", text: text || `[${frame.type ?? "event"}]` };
  } catch {
    return { sessionId: "", text: data };
  }
}

export function App() {
  // Empty means this page's own origin: same-origin deployment, or the Vite dev proxy.
  const [base, setBase] = useState(() => sessionStorage.getItem("delta-web-base") ?? "");
  const [token, setToken] = useState(() => sessionStorage.getItem("delta-web-token") ?? "");
  const [client, setClient] = useState<HeadlessClient | null>(null);
  const [sessions, setSessions] = useState<SessionInfo[]>([]);
  const [active, setActive] = useState<string | null>(null);
  const [lines, setLines] = useState<Line[]>([]);
  const [inbox, setInbox] = useState<InboxItem[]>([]);
  const [input, setInput] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [isSending, setSending] = useState(false);

  const connect = async () => {
    setError(null);
    const next = new HeadlessClient(base, token.trim());
    try {
      const listed = await next.control<{ sessions?: SessionInfo[] }>("sessions.list");
      sessionStorage.setItem("delta-web-base", base);
      sessionStorage.setItem("delta-web-token", token);
      setSessions(listed.sessions ?? []);
      setClient(next);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    }
  };

  const disconnect = () => {
    setClient(null);
    setSessions([]);
    setActive(null);
    setLines([]);
    setInbox([]);
  };

  // The event feed while connected; aborting the signal closes the stream.
  useEffect(() => {
    if (!client) return;
    const controller = new AbortController();
    void client
      .events((frame) => {
        const line = frameLine(frame.data);
        setLines((all) => [...all, line].slice(-500));
      }, controller.signal)
      .catch((cause: unknown) => {
        if (!controller.signal.aborted) {
          setError(cause instanceof Error ? cause.message : String(cause));
        }
      });
    return () => controller.abort();
  }, [client]);

  const refreshInbox = useCallback(async () => {
    if (!client) return;
    try {
      const listed = await client.control<{ items?: InboxItem[] }>("inbox.list", {
        state: "pending",
      });
      setInbox(listed.items ?? []);
    } catch {
      // The event stream reports connection failures; a poll stays quiet.
    }
  }, [client]);

  useEffect(() => {
    if (!client) return;
    void refreshInbox();
    const timer = window.setInterval(() => void refreshInbox(), 5000);
    return () => window.clearInterval(timer);
  }, [client, refreshInbox]);

  const send = async () => {
    const text = input.trim();
    if (!client || !active || !text) return;
    setSending(true);
    try {
      await client.control("runtime.run", { session: active, input: text });
      setLines((all) => [...all, { sessionId: active, text: `You: ${text}` }]);
      setInput("");
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setSending(false);
    }
  };

  const resolve = async (id: string, resolution: string) => {
    if (!client) return;
    try {
      await client.control("inbox.resolve", { id, resolution });
      await refreshInbox();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    }
  };

  if (!client) {
    return (
      <main className="gate">
        <h1>Delta Web</h1>
        <p>Connect to the Headless control plane.</p>
        <label>
          Server
          <input
            aria-label="Server"
            placeholder="http://127.0.0.1:8766 (empty = this page's origin)"
            value={base}
            onChange={(event) => setBase(event.target.value)}
          />
        </label>
        <label>
          Token
          <input
            aria-label="Token"
            type="password"
            value={token}
            onChange={(event) => setToken(event.target.value)}
          />
        </label>
        <button onClick={() => void connect()}>Connect</button>
        {error && <p role="alert">{error}</p>}
      </main>
    );
  }

  const visible = lines.filter((line) => !line.sessionId || line.sessionId === active);

  return (
    <div className="app">
      <header>
        <strong>Delta Web</strong>
        <span className="muted">{client.base || "same origin"}</span>
        <button onClick={disconnect}>Disconnect</button>
        {error && <span role="alert">{error}</span>}
      </header>
      <div className="body">
        <aside className="sessions">
          <h2>Sessions</h2>
          {sessions.length === 0 && <p className="muted">No sessions yet.</p>}
          {sessions.map((session) => (
            <button
              key={session.session_id}
              aria-current={active === session.session_id}
              onClick={() => setActive(session.session_id)}
            >
              {session.title || session.session_id}
            </button>
          ))}
        </aside>
        <section className="chat">
          <h2>{active ? "Transcript" : "Select a session"}</h2>
          <ol data-testid="transcript">
            {visible.map((line, index) => (
              <li key={index}>{line.text}</li>
            ))}
          </ol>
          <div className="composer">
            <textarea
              aria-label="Prompt"
              placeholder="Ask Delta..."
              value={input}
              onChange={(event) => setInput(event.target.value)}
            />
            <button onClick={() => void send()} disabled={!active || isSending || !input.trim()}>
              Send
            </button>
          </div>
        </section>
        <aside className="inbox">
          <h2>Inbox</h2>
          {inbox.length === 0 && <p className="muted">Nothing needs you.</p>}
          {inbox.map((item) => (
            <article key={item.id} data-testid={`inbox-${item.id}`}>
              <strong>{item.title}</strong>
              <p>{item.body}</p>
              <button onClick={() => void resolve(item.id, "allow")}>Allow</button>
              <button onClick={() => void resolve(item.id, "deny")}>Deny</button>
            </article>
          ))}
        </aside>
      </div>
    </div>
  );
}
