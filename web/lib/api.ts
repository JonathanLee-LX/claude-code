import type { Message, ContentBlock } from "./types";

/**
 * Client for the Claude Code web API server (src/server/web-api.ts).
 *
 * The server exposes the agent backend over HTTP + SSE and streams native
 * SDKMessage events. This module maps those events into the same content-block
 * model the web UI already uses to render the terminal TUI (tool_use /
 * tool_result blocks via ToolUseBlock), so the browser experience matches the
 * CLI exactly.
 */

const getServerUrl = (): string =>
  process.env.NEXT_PUBLIC_CLAUDE_CODE_SERVER_URL ?? "http://127.0.0.1:4096";

// Per-conversation session on the server. The server owns full message
// history, so the client only needs to hold the session id.
const sessionByConversation = new Map<string, string>();

async function getOrCreateSession(conversationId: string): Promise<string> {
  const existing = sessionByConversation.get(conversationId);
  if (existing) return existing;

  const res = await fetch(`${getServerUrl()}/session/init`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
  });
  if (!res.ok) {
    throw new Error(`Failed to init session: ${res.status}`);
  }
  const data = (await res.json()) as { session_id: string };
  sessionByConversation.set(conversationId, data.session_id);
  return data.session_id;
}

export type ClaudeCodeStreamEvent =
  | { type: "text"; text: string }
  | { type: "tool_use"; id: string; name: string; input: Record<string, unknown> }
  | { type: "tool_result"; id: string; result: string; is_error?: boolean }
  | { type: "done" }
  | { type: "error"; error: string };

/**
 * Send a prompt to the server and stream back mapped events for one turn.
 * The server maintains conversation history; the client only supplies the
 * latest prompt.
 */
export async function* streamClaudeCode(
  conversationId: string,
  prompt: string,
  signal?: AbortSignal,
): AsyncGenerator<ClaudeCodeStreamEvent> {
  let sessionId: string;
  try {
    sessionId = await getOrCreateSession(conversationId);
  } catch (err) {
    yield { type: "error", error: (err as Error).message };
    return;
  }

  const res = await fetch(`${getServerUrl()}/session/${sessionId}/message`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ prompt }),
    signal,
  });

  if (!res.ok) {
    const err = await res.text();
    yield { type: "error", error: err || `Request failed: ${res.status}` };
    return;
  }

  const reader = res.body?.getReader();
  if (!reader) {
    yield { type: "error", error: "No response body" };
    return;
  }

  const decoder = new TextDecoder();
  let buffer = "";

  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;

      buffer += decoder.decode(value, { stream: true });
      const frames = splitSSEFrames(buffer);
      buffer = frames.rest;
      for (const frame of frames.frames) {
        const event = frame.event;
        const raw = frame.data;
        if (!raw) continue;
        if (raw === "{}" && event === "done") {
          yield { type: "done" };
          continue;
        }
        let msg: any;
        try {
          msg = JSON.parse(raw);
        } catch {
          continue;
        }
        for (const ev of mapSdkMessage(msg)) {
          yield ev;
        }
      }
    }
  } finally {
    reader.releaseLock();
  }

  yield { type: "done" };
}

type SSEFrame = { event?: string; data?: string };

/**
 * Extract complete SSE frames (event + data terminated by a blank line) from
 * the buffer and return the remaining incomplete tail to be prepended to the
 * next chunk.
 */
function splitSSEFrames(buffer: string): { frames: SSEFrame[]; rest: string } {
  const frames: SSEFrame[] = [];
  const lines = buffer.split("\n");
  let current: SSEFrame = {};
  let lastBlank = -1;

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (line === "") {
      if (current.event || current.data) {
        frames.push(current);
        current = {};
      }
      lastBlank = i;
      continue;
    }
    if (line.startsWith("event: ")) current.event = line.slice(7).trim();
    else if (line.startsWith("data: ")) current.data = line.slice(6).trim();
  }

  // Keep everything after the last blank line (incomplete frame in progress).
  const rest = lastBlank >= 0 ? lines.slice(lastBlank + 1).join("\n") : buffer;
  return { frames, rest };
}

/**
 * Translate a single SDKMessage into zero or more client stream events.
 * - stream_event (partial): emit incremental text deltas for live typing.
 * - assistant / user: emit tool_use and tool_result blocks so the UI mirrors
 *   the TUI's tool-rendering. Text blocks are surfaced as `text` deltas too.
 * - result: treated as done (handled by server's `done` frame).
 */
function mapSdkMessage(msg: any): ClaudeCodeStreamEvent[] {
  switch (msg?.type) {
    case "stream_event": {
      const delta = msg.event?.delta;
      if (delta?.type === "text_delta" && typeof delta.text === "string") {
        return [{ type: "text", text: delta.text }];
      }
      return [];
    }
    case "assistant": {
      const content: any[] = Array.isArray(msg.message?.content)
        ? msg.message.content
        : [];
      const events: ClaudeCodeStreamEvent[] = [];
      for (const block of content) {
        if (block?.type === "text" && typeof block.text === "string") {
          events.push({ type: "text", text: block.text });
        } else if (block?.type === "tool_use") {
          events.push({
            type: "tool_use",
            id: block.id,
            name: block.name,
            input: block.input ?? {},
          });
        }
      }
      return events;
    }
    case "user": {
      const content: any[] = Array.isArray(msg.message?.content)
        ? msg.message.content
        : [];
      const events: ClaudeCodeStreamEvent[] = [];
      for (const block of content) {
        if (block?.type === "tool_result") {
          const resultText =
            typeof block.content === "string"
              ? block.content
              : Array.isArray(block.content)
                ? block.content
                    .map((c: any) => (typeof c?.text === "string" ? c.text : ""))
                    .join("")
                : "";
          events.push({
            type: "tool_result",
            id: block.tool_use_id,
            result: resultText,
            is_error: block.is_error,
          });
        }
      }
      return events;
    }
    case "result":
      return [];
    default:
      return [];
  }
}

export async function abortSession(conversationId: string): Promise<void> {
  const sessionId = sessionByConversation.get(conversationId);
  if (!sessionId) return;
  try {
    await fetch(`${getServerUrl()}/session/${sessionId}/abort`, {
      method: "POST",
    });
  } catch {
    // ignore
  }
}

export async function fetchHealth(): Promise<boolean> {
  try {
    const res = await fetch(`${getServerUrl()}/app`, { cache: "no-store" });
    return res.ok;
  } catch {
    return false;
  }
}

export type { Message, ContentBlock };
