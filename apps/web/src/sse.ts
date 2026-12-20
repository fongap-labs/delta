// Server-sent events, parsed from a fetch stream.
//
// EventSource cannot send an Authorization header, so the console reads the
// same `/events` feed through fetch and this small parser instead.

export interface SseFrame {
  id?: number;
  data: string;
}

/**
 * Split complete frames off a growing buffer. Returns the frames and the
 * unfinished tail to keep for the next chunk. `\r\n` is normalized first so a
 * server using CRLF parses the same as one using LF.
 */
export function parseSseChunk(buffer: string): { frames: SseFrame[]; rest: string } {
  const text = buffer.replace(/\r\n/g, "\n");
  const frames: SseFrame[] = [];
  let rest = text;
  for (;;) {
    const end = rest.indexOf("\n\n");
    if (end < 0) break;
    const block = rest.slice(0, end);
    rest = rest.slice(end + 2);
    let id: number | undefined;
    const data: string[] = [];
    for (const line of block.split("\n")) {
      if (line.startsWith(":") || line === "") continue;
      if (line.startsWith("id:")) {
        const value = Number(line.slice(3).trim());
        if (Number.isFinite(value)) id = value;
      } else if (line.startsWith("data:")) {
        data.push(line.slice(5).replace(/^ /, ""));
      }
    }
    if (data.length > 0) frames.push({ id, data: data.join("\n") });
  }
  return { frames, rest };
}
