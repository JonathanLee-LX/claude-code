import { mock, expect, test } from "bun:test"
import type { SDKMessage } from "../entrypoints/agentSdkTypes.js"

// Mock the agent loop so we don't need the (incomplete) upstream sources.
mock.module("../QueryEngine.js", () => ({
  ask: async function* ask(opts: any): AsyncGenerator<SDKMessage> {
    const sid = "test-session"
    yield {
      type: "stream_event",
      event: { type: "content_block_delta", index: 0, delta: { type: "text_delta", text: "Hel" } },
      session_id: sid,
      uuid: "1",
    } as any
    yield {
      type: "stream_event",
      event: { type: "content_block_delta", index: 0, delta: { type: "text_delta", text: "lo" } },
      session_id: sid,
      uuid: "2",
    } as any
    yield {
      type: "assistant",
      message: {
        role: "assistant",
        content: [
          { type: "text", text: "Hello" },
          { type: "tool_use", id: "t1", name: "Bash", input: { command: "ls" } },
        ],
      },
      session_id: sid,
      uuid: "3",
    } as any
    yield {
      type: "user",
      message: {
        role: "user",
        content: [{ type: "tool_result", tool_use_id: "t1", content: "file.txt", is_error: false }],
      },
      session_id: sid,
      uuid: "4",
    } as any
    yield {
      type: "result",
      subtype: "success",
      result: "done",
      session_id: sid,
      uuid: "5",
    } as any
  },
}))

// Mock getCanUseToolFn so we don't load the (incomplete) print.ts graph.
mock.module("../cli/print.js", () => ({
  getCanUseToolFn: () => async () => ({ behavior: "allow" } as any),
}))

const { serveWeb } = await import("./web-api")

const opts = {
  cwd: () => "/tmp",
  commands: [],
  tools: [],
  mcpClients: [],
  agents: [],
  getAppState: () => ({}) as any,
  setAppState: () => {},
  permissionMode: "default",
}

test("web server: /app, /session/init, and SSE message stream", async () => {
  const { port } = await serveWeb({ ...opts, port: 0 })
  const base = `http://127.0.0.1:${port}`

  // GET /app
  const appRes = await fetch(`${base}/app`)
  expect(appRes.status).toBe(200)
  const appJson = await appRes.json()
  expect(appJson.name).toBe("claude-code")

  // POST /session/init
  const initRes = await fetch(`${base}/session/init`, { method: "POST" })
  const { session_id } = await initRes.json()
  expect(session_id).toBeTruthy()

  // POST /session/:id/message (SSE)
  const msgRes = await fetch(`${base}/session/${session_id}/message`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ prompt: "hi" }),
  })
  expect(msgRes.status).toBe(200)
  expect(msgRes.headers.get("content-type")).toContain("text/event-stream")

  const text = await msgRes.text()
  // stream_event deltas -> assistant (tool_use) -> user (tool_result) -> done
  expect(text).toContain("event: stream_event")
  expect(text).toContain("event: assistant")
  expect(text).toContain('"name":"Bash"')
  expect(text).toContain("event: user")
  expect(text).toContain("event: done")
})
