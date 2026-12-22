// Live sessions without a server. One person hosts: their app keeps the booklet and puts every edit in one order.
// The others connect to the host, found by a room code through the Hyperswarm DHT (hole-punched peer-to-peer,
// end-to-end encrypted), or directly by "ip:port" on the same network / over Tailscale.
//
//   booklet.json  edits travel as path ops (shared/patch.ts): host applies, numbers and sends them to everyone
//   faces/, moodboard/  saves are only announced ("Mia modified faces/03-front.psd"); a peer pulls a file when
//                 they want it, from whoever has that version, through the host. Every announcement carries the
//                 content the saver started from (parent), and each folder keeps a ledger of what it last agreed on
//                 (main/sync.ts), so an offer is classified as an update, an older copy, or a conflict: a plain pull
//                 never replaces changes of yours that the other copy lacks.
//   reconnect     a guest compares folders with the host's list and the host's latest offers: what it saved while
//                 away is announced then, what the others saved shows up to pull
//
// Wire format: one JSON message per line. A connection starts with challenge → hello (HMAC of the room code over the
// host's nonce) → welcome (the booklet, the peers, the host's file list).
import { createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto'
import { createReadStream, existsSync } from 'node:fs'
import * as fs from 'node:fs/promises'
import * as net from 'node:net'
import * as os from 'node:os'
import * as path from 'node:path'
import type { Duplex } from 'node:stream'
import { StringDecoder } from 'node:string_decoder'
import { watch, type FSWatcher } from 'chokidar'
import Hyperswarm from 'hyperswarm'
import { apply, type Op } from '@shared/patch'
import type { CollabEvent, CollabFile, CollabPeer, CollabPresence, CollabStatus, CollabWelcome, Project, PullMode, PullResult } from '@shared/types'
import { conflictText } from '@shared/defaults'
import { firewallHint } from './netcheck'
import { SyncLedger, type ConflictWhy, type Relation } from './sync'
import { VersionStore } from './versions'

// 2: file announcements carry parent, welcome carries offers (0.4.3)
const PROTO = 2
export const DIRECT_PORT = 47800
const CHUNK = 256 * 1024
const MAX_LINE = 64 * 1024 * 1024
const MAX_FILE = 2 * 1024 * 1024 * 1024
const SHARED = /^(faces|moodboard)\/.+/
const NOT_SHARED = /(^moodboard\/CONTEXT\.md$|\.tmp-[\d-]+$|~$|\.swp$|\.part$|\.DS_Store$|Thumbs\.db$)/
const COLORS = ['#e0533d', '#3d7fe0', '#2fae62', '#d99a2b', '#9b5de5', '#e05fa8', '#22a9a9', '#7d7d7d']
const CODE_ABC = '0123456789ABCDEFGHJKMNPQRSTVWXYZ'

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Msg = Record<string, any>

export const isSharedPath = (rel: string) => SHARED.test(rel) && !NOT_SHARED.test(rel) && !rel.split('/').includes('..')
const sha = (b: Buffer) => createHash('sha256').update(b).digest('hex')
const hmac = (code: string, nonce: string) => createHmac('sha256', code).update(nonce).digest('hex')
const topicOf = (code: string) => createHash('sha256').update('booklet-builder/live/v1/' + code).digest()

function newCode() {
  const b = randomBytes(10)
  let bits = 0
  let val = 0
  let s = ''
  for (const x of b) {
    val = (val << 8) | x
    bits += 8
    while (bits >= 5) {
      s += CODE_ABC[(val >>> (bits - 5)) & 31]
      bits -= 5
    }
  }
  return s.match(/.{4}/g)!.join('-')
}
/** People type codes: ignore case, dashes and spaces, read O as 0 and I / L as 1. */
export function normalizeCode(c: string) {
  const s = c.toUpperCase().replace(/[^0-9A-Z]/g, '').replace(/O/g, '0').replace(/[IL]/g, '1').replace(/U/g, 'V')
  if (s.length !== 16 || [...s].some((ch) => !CODE_ABC.includes(ch))) throw new Error('That is not a session code (16 letters and digits, like 7K2Q-…)')
  return s.match(/.{4}/g)!.join('-')
}

async function hashFile(abs: string): Promise<{ hash: string; size: number; mtimeMs: number } | null> {
  try {
    const st = await fs.stat(abs)
    if (!st.isFile()) return null
    const h = createHash('sha256')
    await new Promise<void>((res, rej) => createReadStream(abs).on('data', (d) => h.update(d)).on('end', res).on('error', rej))
    return { hash: h.digest('hex'), size: st.size, mtimeMs: st.mtimeMs }
  } catch {
    return null
  }
}

let tmpN = 0
/** Write via a temp file + rename. On Windows the rename fails while another program (Photoshop, a virus scanner,
 * the indexer) holds the file for a moment, so it is retried for a few seconds. */
async function writeAtomic(abs: string, data: Buffer) {
  await fs.mkdir(path.dirname(abs), { recursive: true })
  const tmp = `${abs}.tmp-${process.pid}-${++tmpN}`
  await fs.writeFile(tmp, data)
  for (let i = 0; ; i++) {
    try {
      return await fs.rename(tmp, abs)
    } catch (e) {
      const code = (e as NodeJS.ErrnoException).code
      if (i >= 20 || !['EPERM', 'EBUSY', 'EACCES'].includes(code ?? '')) {
        await fs.rm(tmp, { force: true })
        throw code === 'EBUSY' || code === 'EPERM' ? new Error(`${path.basename(abs)} is in use by another program (close it there, then pull again)`) : e
      }
      await new Promise((r) => setTimeout(r, 250))
    }
  }
}

/** Files opened in an editor from this app (abs paths): pulling one while it is open there is risky. */
const openedInEditor = new Set<string>()
export const noteOpenedInEditor = (abs: string) => void openedInEditor.add(path.resolve(abs))

const stamp = () => new Date().toISOString().replace(/[-:]/g, '').replace('T', '-').slice(0, 15)

/** A promise that gives up after ms (cleanup that must not hang the app). */
const within = (p: Promise<unknown>, ms: number) => Promise.race([p.catch(() => undefined), new Promise((r) => setTimeout(r, ms))])

// ---------------------------------------------------------------- one connection, line-delimited JSON
class Conn {
  private buf = ''
  private dec = new StringDecoder('utf8')
  closed = false
  peer: CollabPeer | null = null
  replaced = false
  constructor(
    readonly sock: Duplex,
    onMsg: (c: Conn, m: Msg) => void,
    onClose: (c: Conn) => void
  ) {
    sock.on('data', (d: Buffer) => {
      this.buf += this.dec.write(d)
      if (this.buf.length > MAX_LINE) return this.close()
      let i: number
      while ((i = this.buf.indexOf('\n')) >= 0) {
        const line = this.buf.slice(0, i)
        this.buf = this.buf.slice(i + 1)
        if (!line) continue
        let m: Msg
        try {
          m = JSON.parse(line)
        } catch {
          continue
        }
        if (m && typeof m.t === 'string') onMsg(this, m)
      }
    })
    sock.on('error', () => undefined)
    sock.on('close', () => {
      if (this.closed) return
      this.closed = true
      onClose(this)
    })
  }
  send(m: Msg): boolean {
    if (this.closed || this.sock.destroyed) return true
    return this.sock.write(JSON.stringify(m) + '\n')
  }
  /** Send and wait for the socket to drain (large transfers). */
  async sendAwait(m: Msg) {
    if (this.send(m)) return
    await new Promise<void>((res) => {
      const done = () => (this.sock.off('drain', done), this.sock.off('close', done), res())
      this.sock.once('drain', done)
      this.sock.once('close', done)
    })
  }
  close() {
    this.sock.destroy()
  }
}

// ---------------------------------------------------------------- the session
interface Pull {
  rel: string
  hash: string
  size: number
  chunks: Buffer[]
  got: number
  resolve(b: Buffer): void
  reject(e: Error): void
  timer: NodeJS.Timeout
}

export class CollabSession {
  role: 'host' | 'guest'
  code: string
  me: CollabPeer
  dir: string | null = null
  state: CollabStatus['state'] = 'connecting'
  message = ''
  private swarm: Hyperswarm | null = null
  private discovery: { flushed(): Promise<void>; refresh(o?: object): Promise<void> } | null = null
  private lookup: NodeJS.Timeout | null = null
  private server: net.Server | null = null
  private port = 0
  private watcher: FSWatcher | null = null
  private ended = false
  // host
  private doc: Project | null = null
  private seq = 0
  private guests = new Map<string, Conn>()
  private owners = new Map<string, string>()
  private forwards = new Map<string, Conn>()
  /** the latest announcement of each file in this session (sent to people who join later) */
  private offers = new Map<string, CollabFile>()
  private hint: string | undefined
  private colorN = 1
  // guest
  private hostConn: Conn | null = null
  private hostPeer: CollabPeer | null = null
  private peers: CollabPeer[] = []
  private address: { host: string; port: number } | null = null
  private bookletId: number | null = null
  private welcomeWaiter: { resolve(w: CollabWelcome): void; reject(e: Error): void } | null = null
  private retry: NodeJS.Timeout | null = null
  /** a connection to the host's computer was made (so a timeout is not the network's fault) */
  private reached = false
  private hostManifest: Record<string, { hash: string; size: number }> = {}
  private hostOffers: CollabFile[] = []
  // both
  private presence = new Map<string, CollabPresence>()
  private pulls = new Map<string, Pull>()
  private reqN = 0
  private justWrote = new Map<string, string>()
  private ledger: SyncLedger | null = null
  /** the latest offer received for each file (its parent is needed to re-check a pull) */
  private received = new Map<string, CollabFile>()

  constructor(
    role: 'host' | 'guest',
    code: string,
    name: string,
    private emit: (e: CollabEvent) => void,
    private versionsOf: (dir: string) => VersionStore = (d) => new VersionStore(d)
  ) {
    this.role = role
    this.code = code
    this.me = { id: randomBytes(8).toString('hex'), name: name || 'someone', color: COLORS[0], host: role === 'host' }
  }

  // ------------------------------------------------------------ start
  static async host(dir: string, project: Project, name: string, emit: (e: CollabEvent) => void, opts: { direct?: boolean; port?: number } = {}) {
    const s = new CollabSession('host', newCode(), name, emit)
    s.dir = dir
    s.ledger = new SyncLedger(dir)
    s.doc = project
    // the DHT's UDP socket on the same port number as the direct TCP one, so one firewall rule ("ufw allow 47800")
    // lets teammates in either way; Hyperswarm moves to a free port by itself when it is taken
    s.swarm = new Hyperswarm({ port: opts.port ?? DIRECT_PORT })
    s.swarm.on('connection', (sock: Duplex) => s.accept(sock))
    s.discovery = s.swarm.join(topicOf(s.code), { server: true, client: false })
    if (opts.direct !== false) await s.listen(opts.port ?? DIRECT_PORT)
    s.hint = firewallHint(s.port || DIRECT_PORT)
    await s.watch()
    // what the host's folder has now is what the session starts from; changes since the last session count as the
    // host's own, so an offer that doesn't build on them is a conflict, not an update
    for (const [rel, f] of Object.entries(await s.manifest())) if (s.ledger.get(rel)?.base !== f.hash) s.ledger.synced(rel, f.hash, true)
    // the code only works once the DHT has our announcement (a few seconds); don't wait forever when offline
    await Promise.race([s.discovery.flushed().catch(() => undefined), new Promise((r) => setTimeout(r, 15000))])
    s.state = 'live'
    s.status()
    return s
  }

  static async join(code: string, name: string, emit: (e: CollabEvent) => void, opts: { address?: string; bookletId?: number | null } = {}) {
    const s = new CollabSession('guest', normalizeCode(code), name, emit)
    s.bookletId = opts.bookletId ?? null
    const welcome = new Promise<CollabWelcome>((resolve, reject) => (s.welcomeWaiter = { resolve, reject }))
    const firewall = 'If the host is on Linux, their firewall may be dropping the connection: their Team tab shows the one command that opens it'
    const timer = setTimeout(() => {
      const why = s.reached
        ? `Reached the host's computer, but the session never answered. Make sure you both run the same Booklet Builder release`
        : opts.address
          ? `No answer from ${opts.address}. Check the host is in the session and the address is right. ${firewall}`
          : `Could not reach the session. Check the code, and that the host still has it open. ${firewall}. On the same network, try the host's direct address`
      s.welcomeWaiter?.reject(new Error(why))
    }, opts.address ? 15000 : 45000)
    s.message = opts.address ? `Connecting to ${opts.address}…` : 'Looking for the session…'
    s.status()
    try {
      if (opts.address) {
        const m = opts.address.trim().match(/^\[?([^\]\s]+?)\]?(?::(\d+))?$/)
        if (!m) throw new Error(`"${opts.address}" is not an address (like 192.168.1.20:${DIRECT_PORT})`)
        s.address = { host: m[1], port: m[2] ? Number(m[2]) : DIRECT_PORT }
        s.dial()
      } else {
        s.swarm = new Hyperswarm()
        s.swarm.on('connection', (sock: Duplex) => s.accept(sock))
        s.discovery = s.swarm.join(topicOf(s.code), { server: false, client: true })
        s.keepLooking()
      }
      const w = await welcome
      return { session: s, welcome: w }
    } catch (e) {
      await s.leave()
      throw e
    } finally {
      clearTimeout(timer)
    }
  }

  /** Guest: look the host up again every few seconds until connected (a lookup that ran before the host's
   * announcement reached the DHT would otherwise wait for Hyperswarm's next refresh, minutes later). */
  private keepLooking() {
    if (this.lookup || !this.discovery) return
    this.lookup = setInterval(() => {
      if (this.ended || this.hostConn) return void (clearInterval(this.lookup!), (this.lookup = null))
      void this.discovery!.refresh({ client: true, server: false }).catch(() => undefined)
    }, 4000)
  }

  private async listen(port: number) {
    const server = net.createServer((sock) => this.accept(sock))
    const tryPort = (p: number) =>
      new Promise<number>((res, rej) => {
        server.once('error', rej)
        server.listen(p, () => (server.off('error', rej), res((server.address() as net.AddressInfo).port)))
      })
    try {
      this.port = await tryPort(port)
    } catch {
      this.port = await tryPort(0)
    }
    this.server = server
  }

  private dial() {
    if (!this.address || this.ended) return
    const sock = net.connect(this.address.port, this.address.host)
    sock.setKeepAlive(true, 5000)
    sock.on('connect', () => {
      this.reached = true
      if (this.state === 'connecting') (this.message = 'Reached the host, saying hello…'), this.status()
    })
    sock.on('error', (e: NodeJS.ErrnoException) => {
      // refused = the computer answered but nothing listens there: say so now instead of after the timeout
      if (e.code !== 'ECONNREFUSED' || this.state !== 'connecting' || this.reached || !this.welcomeWaiter) return
      this.welcomeWaiter.reject(new Error(`${this.address!.host}:${this.address!.port} refused the connection: the host isn't in a session, or listens on another port (their Team tab lists the address)`))
      this.welcomeWaiter = null
    })
    sock.on('close', () => {
      if (this.ended || (this.hostConn && this.hostConn.sock !== sock)) return
      if (this.welcomeWaiter && this.state === 'connecting') return // the join timeout reports it
      this.retry = setTimeout(() => this.dial(), 3000)
    })
    this.accept(sock)
  }

  addresses(): string[] {
    if (!this.port) return []
    const out: string[] = []
    for (const list of Object.values(os.networkInterfaces()))
      for (const a of list ?? []) if (a.family === 'IPv4' && !a.internal) out.push(`${a.address}:${this.port}`)
    return out
  }

  statusObj(): CollabStatus {
    const peers = this.role === 'host' ? [this.me, ...[...this.guests.values()].map((c) => c.peer!).filter(Boolean)] : this.peers
    return {
      state: this.state,
      role: this.role,
      code: this.code,
      addresses: this.role === 'host' ? this.addresses() : [],
      me: this.me,
      peers,
      message: this.message || undefined,
      hint: this.role === 'host' && this.state !== 'ended' ? this.hint : undefined
    }
  }
  private status() {
    this.emit({ t: 'status', status: this.statusObj() })
  }

  // ------------------------------------------------------------ connections
  private accept(sock: Duplex) {
    if (this.ended) return void sock.destroy()
    if (this.role === 'guest' && this.swarm && this.state === 'connecting') {
      this.reached = true
      this.message = 'Found the host, saying hello…'
      this.status()
    }
    const conn = new Conn(sock, (c, m) => void this.onMsg(c, m).catch(() => undefined), (c) => this.onClose(c))
    if (this.role === 'host') {
      const nonce = randomBytes(16).toString('hex')
      ;(conn as Conn & { nonce?: string }).nonce = nonce
      conn.send({ t: 'challenge', nonce, proto: PROTO })
      setTimeout(() => !conn.peer && conn.close(), 15000)
    }
  }

  private onClose(c: Conn) {
    if (this.role === 'host') {
      if (!c.peer || c.replaced) return
      this.guests.delete(c.peer.id)
      this.presence.delete(c.peer.id)
      for (const [req, to] of this.forwards) if (to === c) this.forwards.delete(req)
      this.broadcast({ t: 'peers', peers: this.statusObj().peers })
      this.broadcast({ t: 'presence', id: c.peer.id, p: null })
      this.emit({ t: 'presence', id: c.peer.id, p: null })
      this.emit({ t: 'log', text: `${c.peer.name} left`, by: c.peer.name })
      this.status()
      return
    }
    if (c !== this.hostConn || this.ended) return
    this.hostConn = null
    for (const p of this.pulls.values()) p.reject(new Error('Lost the connection to the host'))
    this.pulls.clear()
    if (this.state === 'live') {
      this.state = 'reconnecting'
      this.message = 'Lost the host. Reconnecting…'
      this.status()
    }
    this.keepLooking()
  }

  private broadcast(m: Msg, except?: Conn) {
    for (const c of this.guests.values()) if (c !== except) c.send(m)
  }

  private async onMsg(c: Conn, m: Msg) {
    if (this.role === 'host') return this.hostMsg(c, m)
    return this.guestMsg(c, m)
  }

  // ------------------------------------------------------------ host side
  private async hostMsg(c: Conn, m: Msg) {
    if (!c.peer) {
      if (m.t !== 'hello') return
      const nonce = (c as Conn & { nonce?: string }).nonce ?? ''
      const want = Buffer.from(hmac(this.code, nonce))
      const got = Buffer.from(String(m.proof ?? ''))
      if (want.length !== got.length || !timingSafeEqual(want, got)) return c.send({ t: 'reject', reason: 'Wrong session code' }), c.close()
      if (m.proto !== PROTO) return c.send({ t: 'reject', reason: 'Your Booklet Builder speaks a different session version: update both apps to the same release' }), c.close()
      if (m.booklet != null && m.booklet !== this.doc!.createdAt)
        return c.send({ t: 'reject', reason: `This session is for "${this.doc!.name}", a different booklet from the one you have open. Close it and join from the start screen` }), c.close()
      const id = /^[0-9a-f]{16}$/.test(String(m.id)) ? String(m.id) : randomBytes(8).toString('hex')
      const old = this.guests.get(id)
      if (old) (old.replaced = true), old.close()
      const peer: CollabPeer = { id, name: String(m.name ?? 'someone').slice(0, 40), color: old?.peer?.color ?? COLORS[this.colorN++ % COLORS.length] }
      c.peer = peer
      this.guests.set(id, c)
      const welcome: CollabWelcome = {
        me: peer,
        peers: this.statusObj().peers,
        project: this.doc!,
        presence: Object.fromEntries(this.presence)
      }
      // offers: the latest save of each file by someone still here, which the host may not have pulled
      const offers = [...this.offers.values()].filter((f) => f.from !== id && (f.from === this.me.id || this.guests.has(f.from)))
      c.send({ t: 'welcome', welcome, seq: this.seq, manifest: await this.manifest(), offers })
      this.broadcast({ t: 'peers', peers: this.statusObj().peers }, c)
      if (!old) this.emit({ t: 'log', text: `${peer.name} joined`, by: peer.name })
      this.status()
      return
    }
    const from = c.peer.id
    switch (m.t) {
      case 'op':
        if (Array.isArray(m.ops)) this.sequence(from, Number(m.cseq) || 0, m.ops)
        break
      case 'presence':
        this.presence.set(from, m.p)
        this.broadcast({ t: 'presence', id: from, p: m.p }, c)
        this.emit({ t: 'presence', id: from, p: m.p })
        break
      case 'file': {
        const f = this.cleanFile(m.file, c.peer)
        if (!f) break
        if (f.hash) this.owners.set(f.hash, from)
        this.offers.set(f.path, f)
        this.broadcast({ t: 'file', file: f }, c)
        await this.toRenderer(f)
        break
      }
      case 'get':
        await this.route(c, String(m.req), String(m.path), String(m.hash))
        break
      case 'chunk':
      case 'fail': {
        const to = this.forwards.get(String(m.req))
        if (to) {
          if (m.t === 'fail' || m.i === m.n - 1) this.forwards.delete(String(m.req))
          await to.sendAwait(m)
        } else this.onChunk(m)
        break
      }
      case 'bye':
        c.close()
        break
    }
  }

  /** Put an edit in the session's order and send it to everyone (back to its author too, as the ack). */
  private sequence(from: string, cseq: number, ops: Op[]) {
    this.doc = apply(this.doc!, ops)
    this.seq++
    const m = { t: 'op', seq: this.seq, from, cseq, ops }
    this.broadcast(m)
    this.emit({ t: 'op', from, cseq, ops })
  }

  /** Someone wants a file: send ours if we have that version, else ask whoever announced it. */
  private async route(c: Conn, req: string, rel: string, hash: string) {
    if (await this.serve(c, req, rel, hash)) return
    const owner = this.guests.get(this.owners.get(hash) ?? '')
    if (owner && owner !== c) {
      this.forwards.set(req, c)
      owner.send({ t: 'get', req, path: rel, hash })
    } else c.send({ t: 'fail', req, reason: 'Nobody in the session has that version of the file any more' })
  }

  // ------------------------------------------------------------ guest side
  private async guestMsg(c: Conn, m: Msg) {
    switch (m.t) {
      case 'challenge':
        c.send({ t: 'hello', proof: hmac(this.code, String(m.nonce)), proto: PROTO, id: this.me.id, name: this.me.name, booklet: this.bookletId })
        return
      case 'reject':
        this.message = String(m.reason ?? 'The host refused the connection')
        if (this.welcomeWaiter) this.welcomeWaiter.reject(new Error(this.message)), (this.welcomeWaiter = null)
        else void this.endWith(this.message)
        return
      case 'welcome': {
        const w = m.welcome as CollabWelcome
        if (this.hostConn && this.hostConn !== c) this.hostConn.close()
        this.hostConn = c
        this.me = { ...w.me }
        this.peers = w.peers
        this.hostPeer = w.peers.find((p) => p.host) ?? null
        this.hostManifest = m.manifest ?? {}
        this.hostOffers = Array.isArray(m.offers) ? m.offers.map((f: Msg) => this.cleanFile(f, null)).filter((f: CollabFile | null): f is CollabFile => !!f) : []
        this.bookletId = w.project.createdAt
        this.presence = new Map(Object.entries(w.presence ?? {}))
        const first = this.state === 'connecting'
        this.state = 'live'
        this.message = ''
        if (this.welcomeWaiter) this.welcomeWaiter.resolve(w), (this.welcomeWaiter = null)
        else if (!first) {
          this.emit({ t: 'rewelcome', welcome: w })
          this.emit({ t: 'log', text: 'Reconnected to the host' })
          void this.announceDifferences()
        }
        this.status()
        return
      }
    }
    if (c !== this.hostConn) return
    switch (m.t) {
      case 'op':
        if (Array.isArray(m.ops)) this.emit({ t: 'op', from: String(m.from), cseq: Number(m.cseq) || 0, ops: m.ops })
        break
      case 'peers': {
        const before = new Map(this.peers.map((p) => [p.id, p]))
        this.peers = m.peers
        for (const p of this.peers) if (!before.has(p.id) && p.id !== this.me.id) this.emit({ t: 'log', text: `${p.name} joined`, by: p.name })
        for (const p of before.values()) if (!this.peers.some((x) => x.id === p.id)) this.emit({ t: 'log', text: `${p.name} left`, by: p.name })
        this.status()
        break
      }
      case 'presence':
        if (m.p) this.presence.set(String(m.id), m.p)
        else this.presence.delete(String(m.id))
        this.emit({ t: 'presence', id: String(m.id), p: m.p ?? null })
        break
      case 'file': {
        const f = this.cleanFile(m.file, null)
        if (f) await this.toRenderer(f)
        break
      }
      case 'get':
        if (!(await this.serve(c, String(m.req), String(m.path), String(m.hash)))) c.send({ t: 'fail', req: m.req, reason: 'That version is gone from their folder' })
        break
      case 'chunk':
      case 'fail':
        this.onChunk(m)
        break
      case 'end':
        void this.endWith(String(m.reason ?? 'The host ended the session'))
        break
    }
  }

  /**
   * After joining, and after every reconnect: compare this folder with the host's files and with the session's latest
   * offers. Theirs that are updates or conflicts go to the log; ours that they lack, or have an older copy of, are
   * offered to everyone (that is how saves made while away, or before joining, reach the others).
   */
  async announceDifferences() {
    if (this.role !== 'guest' || !this.dir || !this.ledger) return
    const L = this.ledger
    const mine = await this.manifest()
    const host = this.hostManifest
    const offered = new Set(this.hostOffers.map((f) => f.path))
    const by = this.hostPeer?.name ?? 'host'
    for (const rel of new Set([...Object.keys(mine), ...Object.keys(host)])) {
      if (!isSharedPath(rel)) continue
      const local = mine[rel]?.hash ?? null
      const remote = host[rel]?.hash ?? null
      const e = L.get(rel)
      if (local === remote) {
        if (local && e?.base !== local) L.synced(rel, local, false)
        continue
      }
      if (remote === null) {
        // the host has no copy: ours is new to them (if they deleted it, they see it as a file to pull back)
        if (!offered.has(rel)) this.announce({ path: rel, hash: local, size: mine[rel]?.size ?? 0 }, e?.base ?? null, true)
        continue
      }
      const c = L.classify(rel, local, remote, undefined, this.inHistory)
      if (c.rel === 'older') {
        // they are behind us: offer ours as built on their copy, so it is a plain update for them
        this.announce({ path: rel, hash: local, size: mine[rel]?.size ?? 0 }, remote, true)
        continue
      }
      await this.toRenderer({ path: rel, hash: remote, size: host[rel].size, by, from: this.hostPeer?.id ?? '', at: Date.now(), initial: true }, c)
      // we changed it while away and they moved on too: tell everyone there are two versions
      if (c.rel === 'conflict' && c.why === 'away' && local) this.announce({ path: rel, hash: local, size: mine[rel].size }, e?.base ?? null, true)
    }
    // the latest saves of people still here that the host hasn't pulled
    for (const f of this.hostOffers) if (f.from !== this.me.id && f.hash !== (host[f.path]?.hash ?? null)) await this.toRenderer({ ...f, initial: true })
  }

  // ------------------------------------------------------------ both sides
  /** The booklet folder is open here: watch it and (guest) compare with the host's files. */
  async attach(dir: string) {
    this.dir = dir
    this.ledger ??= new SyncLedger(dir)
    await this.watch()
    await this.announceDifferences()
  }

  /** An edit from this window's renderer. */
  sendOp(cseq: number, ops: Op[]) {
    if (this.role === 'host') this.sequence(this.me.id, cseq, ops)
    else this.hostConn?.send({ t: 'op', cseq, ops })
  }
  sendPresence(p: CollabPresence) {
    if (this.role === 'host') {
      this.presence.set(this.me.id, p)
      this.broadcast({ t: 'presence', id: this.me.id, p })
    } else this.hostConn?.send({ t: 'presence', p })
  }

  private cleanFile(f: Msg | undefined, peer: CollabPeer | null): CollabFile | null {
    if (!f || !isSharedPath(String(f.path))) return null
    const hashOf = (v: unknown) => (v === null ? null : /^[0-9a-f]{64}$/.test(String(v)) ? String(v) : undefined)
    const hash = hashOf(f.hash)
    if (hash === undefined) return null
    const parent = 'parent' in f ? hashOf(f.parent) : undefined
    return {
      path: String(f.path),
      hash,
      size: Number(f.size) || 0,
      by: peer?.name ?? String(f.by ?? 'someone').slice(0, 40),
      from: peer?.id ?? String(f.from ?? ''),
      at: Number(f.at) || Date.now(),
      ...(parent !== undefined ? { parent } : {}),
      ...(f.resolved === 'took' || f.resolved === 'kept' ? { resolved: f.resolved as 'took' | 'kept' } : {})
    }
  }

  /** Content in this folder's version history (an old copy of ours, for files the ledger has no entry for yet). */
  private inHistory = (h: string) => {
    try {
      return !!this.dir && this.versionsOf(this.dir).hasObject(h)
    } catch {
      return false
    }
  }

  /** Pass an offer to this window, classified against our copy (sync.ts). */
  private async toRenderer(f: CollabFile, pre?: { rel: Relation; why?: ConflictWhy }) {
    this.received.set(f.path, f)
    const local = this.dir ? await hashFile(path.join(this.dir, f.path)) : null
    const lh = local?.hash ?? null
    const c = pre ?? this.ledger?.classify(f.path, lh, f.hash, f.parent, this.inHistory) ?? { rel: lh === f.hash ? 'same' : 'update' }
    if (c.rel === 'same' && f.hash && this.ledger && this.ledger.get(f.path)?.base !== f.hash) this.ledger.synced(f.path, f.hash, false)
    if (c.rel === 'same' && f.initial) return
    this.emit({ t: 'file', file: { ...f, relation: c.rel, why: c.why, mineAt: local?.mtimeMs } })
  }

  private manifestCache = new Map<string, { size: number; mtimeMs: number; hash: string }>()
  /** Shared files of the folder: path → hash + size (hashes cached by size + mtime). */
  async manifest(): Promise<Record<string, { hash: string; size: number }>> {
    const out: Record<string, { hash: string; size: number }> = {}
    if (!this.dir) return out
    const visit = async (rel: string) => {
      let entries: import('node:fs').Dirent[]
      try {
        entries = await fs.readdir(path.join(this.dir!, rel), { withFileTypes: true })
      } catch {
        return
      }
      for (const e of entries) {
        const r = `${rel}/${e.name}`
        if (e.isDirectory()) await visit(r)
        else if (e.isFile() && isSharedPath(r)) {
          const abs = path.join(this.dir!, r)
          let st: import('node:fs').Stats
          try {
            st = await fs.stat(abs)
          } catch {
            continue
          }
          const c = this.manifestCache.get(r)
          if (c && c.size === st.size && c.mtimeMs === st.mtimeMs) out[r] = { hash: c.hash, size: c.size }
          else {
            const h = await hashFile(abs)
            if (!h) continue
            this.manifestCache.set(r, { size: st.size, mtimeMs: st.mtimeMs, hash: h.hash })
            out[r] = { hash: h.hash, size: h.size }
          }
        }
      }
    }
    await visit('faces')
    await visit('moodboard')
    return out
  }

  private async watch() {
    if (!this.dir || this.watcher) return
    const dir = this.dir
    await fs.mkdir(path.join(dir, 'faces'), { recursive: true })
    await fs.mkdir(path.join(dir, 'moodboard'), { recursive: true })
    this.watcher = watch([path.join(dir, 'faces'), path.join(dir, 'moodboard')], {
      ignoreInitial: true,
      awaitWriteFinish: { stabilityThreshold: 400, pollInterval: 100 },
      ignored: (p: string) => /\.tmp-[\d-]+$|~$|\.swp$|\.part$/.test(p)
    })
    const rel = (abs: string) => path.relative(dir, abs).split(path.sep).join('/')
    const changed = async (abs: string) => {
      const r = rel(abs)
      if (!isSharedPath(r)) return
      const h = await hashFile(abs)
      if (!h) return
      if (this.justWrote.get(r) === h.hash) return void this.justWrote.delete(r)
      // already what the session has (a pull landing, a save that changed nothing)
      if (this.ledger?.get(r)?.base === h.hash) return
      this.announce({ path: r, hash: h.hash, size: h.size }, this.ledger?.get(r)?.base ?? null)
    }
    const removed = (abs: string) => {
      const r = rel(abs)
      if (!isSharedPath(r)) return
      if (this.justWrote.get(r) === 'deleted') return void this.justWrote.delete(r)
      if (this.ledger?.has(r) && this.ledger.get(r)!.base === null) return
      this.announce({ path: r, hash: null, size: 0 }, this.ledger?.get(r)?.base ?? null)
    }
    this.watcher.on('add', (p) => void changed(p)).on('change', (p) => void changed(p)).on('unlink', removed)
  }

  /** Offer our copy of a file to everyone. parent = the content it was made from (what they need to have for it to
   * be a plain update). Not connected: it stays out of the ledger, and the next reconnect offers it. */
  private announce(f: { path: string; hash: string | null; size: number }, parent: string | null, initial = false, resolved?: 'took' | 'kept') {
    const file: CollabFile = { ...f, parent, by: this.me.name, from: this.me.id, at: Date.now(), ...(resolved ? { resolved } : {}) }
    const sent = this.role === 'host' || (!!this.hostConn && this.state === 'live')
    if (this.role === 'host') {
      if (f.hash) this.owners.set(f.hash, this.me.id)
      this.offers.set(f.path, file)
      this.broadcast({ t: 'file', file })
    } else if (sent) this.hostConn!.send({ t: 'file', file })
    // took: we now have what they have, which is not a save of ours (pull() updated the ledger)
    if (sent && resolved !== 'took') this.ledger?.synced(f.path, f.hash, true)
    this.emit({ t: 'file', file: { ...file, mine: true, relation: 'same', ...(initial ? { initial } : {}), ...(sent ? {} : { unsent: true }) } })
  }

  /** Send our copy of a file if it has this content (from the folder, or the version history). */
  private async serve(c: Conn, req: string, rel: string, hash: string): Promise<boolean> {
    if (!this.dir || !isSharedPath(rel)) return false
    let buf: Buffer | null = null
    try {
      const b = await fs.readFile(path.join(this.dir, rel))
      if (sha(b) === hash) buf = b
    } catch {
      /* not here */
    }
    if (!buf) {
      const vs = this.versionsOf(this.dir)
      if (/^[0-9a-f]{64}$/.test(hash) && vs.hasObject(hash)) buf = await vs.blob(hash)
    }
    if (!buf) {
      // a copy we set aside when keeping ours
      const aside = this.asides.get(hash)
      if (aside) buf = await fs.readFile(aside).catch(() => null)
      if (buf && sha(buf) !== hash) buf = null
    }
    if (!buf) return false
    const n = Math.max(1, Math.ceil(buf.length / CHUNK))
    for (let i = 0; i < n; i++) await c.sendAwait({ t: 'chunk', req, i, n, size: buf.length, data: buf.subarray(i * CHUNK, (i + 1) * CHUNK).toString('base64') })
    return true
  }
  private asides = new Map<string, string>()

  /**
   * Take a file someone offered (see PullMode). safe refuses when it is not a plain update (a "CONFLICT: …" error),
   * and re-checks after the download in case you saved meanwhile. Your replaced copy goes to .booklet/replaced/.
   */
  async pull(rel: string, hash: string | null, size = 0, mode: PullMode = 'safe'): Promise<PullResult> {
    if (!this.dir) throw new Error('No booklet folder is open')
    if (!isSharedPath(rel)) throw new Error(`${rel} is not a shared file`)
    const abs = path.join(this.dir, rel)
    const local = await hashFile(abs)
    const lh = local?.hash ?? null
    const out: PullResult = openedInEditor.has(path.resolve(abs)) ? { openInEditor: true } : {}
    const check = (now: string | null) => {
      if (mode !== 'safe' || !this.ledger) return
      const offer = this.received.get(rel)
      const c = this.ledger.classify(rel, now, hash, offer && offer.hash === hash ? offer.parent : undefined, this.inHistory)
      if (c.rel === 'conflict') throw new Error(`CONFLICT: ${conflictText(c.why)}. Choose Take theirs or Keep mine`)
      if (c.rel === 'older') throw new Error('OLDER: their copy is older than yours (yours has been offered to them)')
    }
    check(lh)
    if (mode === 'mine') {
      // keep ours: theirs counts as an older version from now on; it is kept aside, and ours goes out built on it
      this.ledger?.superseded(rel, hash)
      if (hash && lh !== hash) {
        try {
          const buf = await this.fetch(rel, hash, size)
          const to = path.join(this.dir, '.booklet', 'conflicts', stamp(), rel)
          await writeAtomic(to, buf)
          this.asides.set(hash, to)
          out.asideAt = path.relative(this.dir, to).split(path.sep).join('/')
        } catch {
          /* theirs is gone: keeping ours still resolves it */
        }
      }
      if (lh !== hash) this.announce({ path: rel, hash: lh, size: local?.size ?? 0 }, hash, false, 'kept')
      return out
    }
    if (hash === null) {
      await this.backup(rel)
      this.ledger?.superseded(rel, lh)
      this.ledger?.synced(rel, null, false)
      if (existsSync(abs)) {
        this.justWrote.set(rel, 'deleted')
        await fs.rm(abs, { force: true })
      }
      if (mode === 'theirs') this.announce({ path: rel, hash: null, size: 0 }, null, false, 'took')
      return out
    }
    if (lh === hash) {
      this.ledger?.synced(rel, hash, false)
      return out
    }
    if (size > MAX_FILE) throw new Error('That file is too big to send through the session')
    const buf = await this.fetch(rel, hash, size)
    // you may have saved while it downloaded
    const now = (await hashFile(abs))?.hash ?? null
    if (now !== lh) check(now)
    await this.backup(rel)
    this.ledger?.superseded(rel, now)
    this.ledger?.synced(rel, hash, false)
    this.justWrote.set(rel, hash)
    await writeAtomic(abs, buf)
    // tell the others the conflict is settled (their conflict entry about our copy clears)
    if (mode === 'theirs') this.announce({ path: rel, hash, size: buf.length }, hash, false, 'took')
    return out
  }

  /** Download content `hash` of rel from whoever has it (through the host). */
  private async fetch(rel: string, hash: string, size: number): Promise<Buffer> {
    const req = `${this.me.id}-${++this.reqN}`
    const done = new Promise<Buffer>((resolve, reject) => {
      const timer = setTimeout(() => (this.pulls.delete(req), reject(new Error('The transfer stalled'))), 120000)
      this.pulls.set(req, { rel, hash, size, chunks: [], got: 0, resolve, reject, timer })
    })
    const drop = (why: string) => {
      const p = this.pulls.get(req)!
      clearTimeout(p.timer)
      this.pulls.delete(req)
      done.catch(() => undefined)
      return new Error(why)
    }
    if (this.role === 'guest') {
      if (!this.hostConn) throw drop('Not connected to the host')
      this.hostConn.send({ t: 'get', req, path: rel, hash })
    } else {
      const owner = this.guests.get(this.owners.get(hash) ?? '')
      if (!owner) throw drop('Nobody in the session has that version of the file any more')
      owner.send({ t: 'get', req, path: rel, hash })
    }
    return done
  }

  private onChunk(m: Msg) {
    const p = this.pulls.get(String(m.req))
    if (!p) return
    p.timer.refresh()
    if (m.t === 'fail') {
      clearTimeout(p.timer)
      this.pulls.delete(String(m.req))
      return p.reject(new Error(String(m.reason ?? 'The transfer failed')))
    }
    const b = Buffer.from(String(m.data ?? ''), 'base64')
    p.chunks.push(b)
    p.got += b.length
    const total = Number(m.size) || p.size
    if (m.i % 8 === 0 || m.i === m.n - 1) this.emit({ t: 'progress', path: p.rel, got: p.got, total })
    if (m.i !== m.n - 1) return
    clearTimeout(p.timer)
    this.pulls.delete(String(m.req))
    const buf = Buffer.concat(p.chunks)
    if (sha(buf) !== p.hash) return p.reject(new Error('The file arrived damaged; try again'))
    p.resolve(buf)
  }

  /** Keep the copy a pull is about to replace. */
  private async backup(rel: string) {
    const abs = path.join(this.dir!, rel)
    if (!existsSync(abs)) return
    const to = path.join(this.dir!, '.booklet', 'replaced', stamp(), rel)
    await fs.mkdir(path.dirname(to), { recursive: true })
    await fs.copyFile(abs, to)
  }

  // ------------------------------------------------------------ end
  private async endWith(reason: string) {
    if (this.ended) return
    this.message = reason
    await this.leave(true)
  }

  async leave(keepMessage = false) {
    if (this.ended) return
    this.ended = true
    if (this.retry) clearTimeout(this.retry)
    if (this.lookup) clearInterval(this.lookup)
    if (this.role === 'host') for (const c of this.guests.values()) c.send({ t: 'end', reason: `${this.me.name} ended the session` })
    else this.hostConn?.send({ t: 'bye' })
    for (const p of this.pulls.values()) clearTimeout(p.timer), p.reject(new Error('The session ended'))
    this.pulls.clear()
    await new Promise((r) => setTimeout(r, 150))
    for (const c of this.guests.values()) c.close()
    this.hostConn?.close()
    this.server?.close()
    // neither may hang the app: a stuck DHT shutdown used to leave a failed join on "connecting" for good
    await within(this.watcher?.close() ?? Promise.resolve(), 2000)
    await within(this.swarm?.destroy() ?? Promise.resolve(), 3000)
    await this.ledger?.flush()
    this.state = 'ended'
    if (!keepMessage) this.message = ''
    this.welcomeWaiter?.reject(new Error(this.message || 'Left the session'))
    this.welcomeWaiter = null
    this.status()
  }
}
