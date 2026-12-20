// Minimal MCP server (Streamable HTTP, JSON responses, stateless) on 127.0.0.1.
// Tools come from the renderer's command registry; calls are forwarded to the renderer over IPC,
// so an agent drives exactly the same commands as the menus. A few tools live here in main
// (window screenshot), because only main can do them.
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http'
import type { ToolResult, ToolSpec } from '@shared/types'

const PROTOCOLS = ['2025-11-25', '2025-06-18', '2025-03-26', '2024-11-05']
const MAX_BODY = 8 * 1024 * 1024

export interface McpHost {
  /** Tools published by the renderer (empty until the window has loaded). */
  tools(): ToolSpec[]
  /** Run a renderer tool. */
  call(name: string, args: Record<string, unknown>): Promise<ToolResult>
  /** Tools implemented in main. */
  local: { spec: ToolSpec; run(args: Record<string, unknown>): Promise<ToolResult> }[]
  version: string
}

type Rpc = { jsonrpc: '2.0'; id?: string | number | null; method: string; params?: Record<string, unknown> }

export class McpServer {
  private server: Server | null = null
  port = 0
  error: string | undefined

  constructor(private host: McpHost) {}

  get running() {
    return !!this.server?.listening
  }

  async start(port: number) {
    await this.stop()
    this.error = undefined
    const srv = createServer((req, res) => void this.handle(req, res))
    await new Promise<void>((resolve) => {
      srv.once('error', (err: NodeJS.ErrnoException) => {
        this.error = err.code === 'EADDRINUSE' ? `Port ${port} is in use` : err.message
        resolve()
      })
      srv.listen(port, '127.0.0.1', () => resolve())
    })
    if (this.error) return
    this.server = srv
    this.port = port
  }

  async stop() {
    const s = this.server
    this.server = null
    if (s) await new Promise<void>((r) => s.close(() => r()))
  }

  private async handle(req: IncomingMessage, res: ServerResponse) {
    // Only local, non-browser callers: check Host (DNS rebinding) and Origin (web pages).
    const hostOk = /^(127\.0\.0\.1|localhost|\[::1\])(:\d+)?$/.test(req.headers.host ?? '')
    const origin = req.headers.origin
    const originOk = !origin || /^https?:\/\/(127\.0\.0\.1|localhost|\[::1\])(:\d+)?$/.test(origin)
    if (!hostOk || !originOk) return send(res, 403, { error: 'forbidden' })

    const url = new URL(req.url ?? '/', 'http://localhost')
    if (url.pathname !== '/mcp') return send(res, 404, { error: 'Booklet Builder MCP lives at /mcp' })
    if (req.method === 'GET' || req.method === 'DELETE') return send(res, 405, { error: 'method not allowed' }, { allow: 'POST' })
    if (req.method !== 'POST') return send(res, 405, { error: 'method not allowed' }, { allow: 'POST' })

    let body: unknown
    try {
      body = JSON.parse(await readBody(req))
    } catch {
      return send(res, 400, rpcError(null, -32700, 'Parse error'))
    }
    const batch = Array.isArray(body)
    const msgs = (batch ? body : [body]) as Rpc[]
    const out = (await Promise.all(msgs.map((m) => this.dispatch(m)))).filter((r) => r !== null)
    if (!out.length) {
      res.writeHead(202).end()
      return
    }
    send(res, 200, batch ? out : out[0])
  }

  private async dispatch(m: Rpc): Promise<object | null> {
    if (!m || m.jsonrpc !== '2.0' || typeof m.method !== 'string') return rpcError(m?.id ?? null, -32600, 'Invalid request')
    const isNote = m.id === undefined || m.id === null
    try {
      const result = await this.method(m.method, m.params ?? {})
      return isNote ? null : { jsonrpc: '2.0', id: m.id, result }
    } catch (err) {
      if (isNote) return null
      const e = err as { code?: number; message?: string }
      return rpcError(m.id!, e.code ?? -32603, e.message ?? String(err))
    }
  }

  private async method(method: string, params: Record<string, unknown>): Promise<unknown> {
    switch (method) {
      case 'initialize': {
        const asked = String(params.protocolVersion ?? '')
        return {
          protocolVersion: PROTOCOLS.includes(asked) ? asked : PROTOCOLS[0],
          capabilities: { tools: { listChanged: false } },
          serverInfo: { name: 'booklet-builder', title: 'Booklet Builder', version: this.host.version },
          instructions:
            'Drives the open Booklet Builder window: the same commands as its menus. Lengths are millimetres. ' +
            'Leaves are referenced by id, by 1-based position, or by exact name; omit leaf/side to use the current selection. ' +
            'Start with get_booklet. Edits are undoable in the app (undo / redo); use batch to make several edits one undo step. ' +
            'Moodboard: read get_moodboard / get_page_moodboard (text) before designing a page. Only call view_mood_image for items with needsLook = true, ' +
            'then save what you saw with set_mood_context so nobody has to look again. Expand the user\'s takeaways with update_mood_entry (detail), ' +
            'and mark them applied or dropped as the design moves on. Things you write are marked as the agent\'s.'
        }
      }
      case 'ping':
        return {}
      case 'tools/list':
        return { tools: this.allTools().map(toWire) }
      case 'tools/call': {
        const name = String(params.name ?? '')
        const args = (params.arguments ?? {}) as Record<string, unknown>
        const local = this.host.local.find((t) => t.spec.name === name)
        if (!local && !this.host.tools().some((t) => t.name === name)) throw { code: -32602, message: `Unknown tool: ${name}` }
        let r: ToolResult
        try {
          r = local ? await local.run(args) : await this.host.call(name, args)
        } catch (err) {
          r = { text: err instanceof Error ? err.message : String(err), isError: true }
        }
        return toContent(r)
      }
      case 'resources/list':
        return { resources: [] }
      case 'prompts/list':
        return { prompts: [] }
      default:
        if (method.startsWith('notifications/')) return {}
        throw { code: -32601, message: `Method not found: ${method}` }
    }
  }

  allTools(): ToolSpec[] {
    return [...this.host.tools(), ...this.host.local.map((l) => l.spec)]
  }
}

function toWire(t: ToolSpec) {
  return {
    name: t.name,
    title: t.title,
    description: t.description,
    inputSchema: t.inputSchema,
    annotations: { title: t.title, readOnlyHint: !!t.readOnly }
  }
}

function toContent(r: ToolResult) {
  const content: object[] = []
  if (r.text) content.push({ type: 'text', text: r.text })
  if (r.json !== undefined) content.push({ type: 'text', text: JSON.stringify(r.json, null, 2) })
  if (r.image) content.push({ type: 'image', data: r.image, mimeType: r.mimeType ?? 'image/png' })
  if (!content.length) content.push({ type: 'text', text: 'ok' })
  return { content, isError: !!r.isError }
}

function rpcError(id: string | number | null, code: number, message: string) {
  return { jsonrpc: '2.0', id, error: { code, message } }
}

function send(res: ServerResponse, status: number, body: unknown, headers: Record<string, string> = {}) {
  res.writeHead(status, { 'content-type': 'application/json', ...headers })
  res.end(JSON.stringify(body))
}

function readBody(req: IncomingMessage): Promise<string> {
  return new Promise((resolve, reject) => {
    let size = 0
    const chunks: Buffer[] = []
    req.on('data', (c: Buffer) => {
      size += c.length
      if (size > MAX_BODY) {
        reject(new Error('too large'))
        req.destroy()
      } else chunks.push(c)
    })
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')))
    req.on('error', reject)
  })
}
