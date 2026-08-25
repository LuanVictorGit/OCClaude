/**
 * Helpers para Server-Sent Events (SSE) - formato Anthropic
 */

export function sseHeaders() {
  return {
    "Content-Type": "text/event-stream",
    "Cache-Control": "no-cache, no-transform",
    Connection: "keep-alive",
    "X-Accel-Buffering": "no",
  };
}

export function formatSSE(event, data) {
  let out = "";
  if (event) out += `event: ${event}\n`;
  out += `data: ${JSON.stringify(data)}\n\n`;
  return out;
}

export function parseSSEChunk(chunkStr) {
  // Parse múltiplos eventos SSE em um chunk
  const events = [];
  const parts = chunkStr.split("\n\n");
  for (const part of parts) {
    if (!part.trim()) continue;
    let event = null;
    let data = null;
    for (const line of part.split("\n")) {
      if (line.startsWith("event:")) event = line.slice(6).trim();
      else if (line.startsWith("data:")) data = line.slice(5).trim();
    }
    if (data) {
      try {
        events.push({ event, data: JSON.parse(data) });
      } catch {
        events.push({ event, data });
      }
    }
  }
  return events;
}
