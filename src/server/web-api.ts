/**
 * Web API server for Claude Code.
 *
 * Implements a client/server split inspired by opencode's `serve` command:
 * a single HTTP server (built on Hono, running on Bun) exposes a REST + SSE
 * API so any client — web UI, desktop app, or another terminal — can drive
 * the same agent backend. The agent loop itself is `ask()` from QueryEngine,
 * whose `AsyncGenerator<SDKMessage>` is a natural source for Server-Sent
 * Events.
 *
 * Lifecycle:
 *   GET  /app              -> application metadata
 *   GET  /session          -> list active sessions
 *   POST /session/init     -> create a session, returns { session_id }
 *   POST /session/:id/message   -> SSE stream of SDKMessage events for one turn
 *   POST /session/:id/abort     -> abort the running turn
 *   GET  /session/:id      -> session status
 */

import { Hono } from 'hono'
import { streamSSE } from 'hono/streaming'
import { randomUUID } from 'node:crypto'
import type { SDKMessage } from '../entrypoints/agentSdkTypes.js'
import type { Message } from '../types/message.js'
import type { AppState } from '../state/AppStateStore.js'
import type {
  Command,
  Tools,
  MCPServerConnection,
  AgentDefinition,
  ThinkingConfig,
  CanUseToolFn,
  FileStateCache,
} from '../QueryEngine.js'
import { ask } from '../QueryEngine.js'
import { getCanUseToolFn } from '../cli/print.js'
import {
  createFileStateCacheWithSizeLimit,
  READ_FILE_STATE_CACHE_SIZE,
} from '../utils/fileStateCache.js'

export type ServeWebOptions = {
  cwd: () => string
  commands: Command[]
  tools: Tools
  mcpClients: MCPServerConnection[]
  agents: AgentDefinition[]
  getAppState: () => AppState
  setAppState: (f: (prev: AppState) => AppState) => void
  /** Raw permission-mode string for tool permission checks. */
  permissionMode: string
  verbose?: boolean
  thinkingConfig?: ThinkingConfig
  maxTurns?: number
  maxBudgetUsd?: number
  systemPrompt?: string
  appendSystemPrompt?: string
  userSpecifiedModel?: string
  fallbackModel?: string
  /** Host to bind. Defaults to 127.0.0.1 per opencode. */
  host?: string
  /** Port to listen on. 0 picks a random free port. */
  port?: number
}

type Session = {
  id: string
  createdAt: number
  lastActiveAt: number
  mutableMessages: Message[]
  readFileState: FileStateCache
  abortController: AbortController
  /** Resolvers for in-flight message SSE streams keyed by request id. */
  running: boolean
  permissionMode: string
}

const sessions = new Map<string, Session>()

function createSession(opts: ServeWebOptions): Session {
  const id = randomUUID()
  return {
    id,
    createdAt: Date.now(),
    lastActiveAt: Date.now(),
    mutableMessages: [],
    readFileState: createFileStateCacheWithSizeLimit(READ_FILE_STATE_CACHE_SIZE, 25 * 1024 * 1024),
    abortController: new AbortController(),
    running: false,
    permissionMode: opts.permissionMode,
  }
}

/**
 * Run one turn of `ask()` for a session and emit each SDKMessage to the
 * supplied sink. Mirrors the parameter list used by runHeadlessStreaming's
 * ask() call so behavior matches the headless CLI path.
 */
async function* runTurn(
  session: Session,
  prompt: string,
  opts: ServeWebOptions,
): AsyncGenerator<SDKMessage> {
  const canUseTool: CanUseToolFn = getCanUseToolFn(
    undefined,
    // Minimal StructuredIO stub. With permissionPromptToolName=undefined the
    // returned canUseTool never touches structuredIO, so this is only used to
    // satisfy the type. Permission decisions fall back to hasPermissionsToUseTool.
    // biome-ignore lint/suspicious/noExplicitAny: stub for the SDK StructuredIO type
    { write: () => {} } as any,
    () => opts.getAppState().mcp.tools,
    () => {},
  )

  yield* ask({
    commands: opts.commands,
    prompt,
    cwd: opts.cwd(),
    tools: opts.tools,
    verbose: opts.verbose,
    mcpClients: opts.mcpClients,
    thinkingConfig: opts.thinkingConfig,
    maxTurns: opts.maxTurns,
    maxBudgetUsd: opts.maxBudgetUsd,
    canUseTool,
    userSpecifiedModel: opts.userSpecifiedModel,
    fallbackModel: opts.fallbackModel,
    customSystemPrompt: opts.systemPrompt,
    appendSystemPrompt: opts.appendSystemPrompt,
    getAppState: opts.getAppState,
    setAppState: opts.setAppState,
    mutableMessages: session.mutableMessages,
    getReadFileCache: () => session.readFileState,
    setReadFileCache: cache => {
      session.readFileState = cache
    },
    agents: opts.agents,
    abortController: session.abortController,
    includePartialMessages: true,
  })
}

export async function serveWeb(opts: ServeWebOptions): Promise<{
  url: string
  port: number
}> {
  const host = opts.host ?? '127.0.0.1'
  const app = new Hono()

  app.get('/app', c => {
    return c.json({
      name: 'claude-code',
      version: 'web-api',
      transport: 'sse',
    })
  })

  app.get('/session', c => {
    return c.json({
      sessions: [...sessions.values()].map(s => ({
        id: s.id,
        createdAt: s.createdAt,
        lastActiveAt: s.lastActiveAt,
        running: s.running,
        permissionMode: s.permissionMode,
      })),
    })
  })

  app.post('/session/init', c => {
    const session = createSession(opts)
    sessions.set(session.id, session)
    return c.json({ session_id: session.id })
  })

  app.get('/session/:id', c => {
    const session = sessions.get(c.req.param('id'))
    if (!session) return c.json({ error: 'session not found' }, 404)
    return c.json({
      id: session.id,
      createdAt: session.createdAt,
      lastActiveAt: session.lastActiveAt,
      running: session.running,
      permissionMode: session.permissionMode,
    })
  })

  app.post('/session/:id/message', async c => {
    const session = sessions.get(c.req.param('id'))
    if (!session) return c.json({ error: 'session not found' }, 404)

    const body = await c.req.json<{ prompt?: string }>().catch(() => ({}))
    const prompt = body.prompt
    if (typeof prompt !== 'string' || prompt.length === 0) {
      return c.json({ error: 'missing "prompt"' }, 400)
    }

    if (session.running) {
      return c.json({ error: 'session is already processing a message' }, 409)
    }

    session.lastActiveAt = Date.now()
    session.running = true
    session.abortController = new AbortController()

    return streamSSE(c, async stream => {
      try {
        for await (const message of runTurn(session, prompt, opts)) {
          await stream.writeSSE({
            event: message.type,
            data: JSON.stringify(message),
          })
        }
        await stream.writeSSE({ event: 'done', data: '{}' })
      } catch (err) {
        await stream.writeSSE({
          event: 'error',
          data: JSON.stringify({
            message: err instanceof Error ? err.message : String(err),
          }),
        })
      } finally {
        session.running = false
        session.lastActiveAt = Date.now()
      }
    })
  })

  app.post('/session/:id/abort', c => {
    const session = sessions.get(c.req.param('id'))
    if (!session) return c.json({ error: 'session not found' }, 404)
    session.abortController.abort()
    return c.json({ aborted: true })
  })

  const server = Bun.serve({
    port: opts.port ?? 0,
    hostname: host,
    fetch: app.fetch,
  })

  const port = server.port
  const url = `http://${host}:${port}`
  // biome-ignore lint/suspicious/noConsole:: intentional server startup output
  console.log(`Claude Code web server listening on ${url}`)
  return { url, port }
}
