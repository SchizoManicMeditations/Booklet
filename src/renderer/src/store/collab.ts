// Live session, renderer side: keeps booklet.json in step with everyone (see main/collab.ts for the wire).
//
// Every change of S().project that this window makes is diffed (shared/patch.ts) and sent as ops. The host puts all
// ops in one order and sends them back; we keep `confirmed` (the booklet in the host's order) and `pending` (our ops
// it hasn't confirmed yet). When someone else's op arrives: booklet = confirmed + their op + our pending ops, so our
// own edits never jump back. Their ops are also applied to the undo history, so Undo takes back only our own edits.
//
// Files (PSDs, art, moodboard images) are not synced: saves are announced into `log`, and pulled on request. Main
// classifies each offer against our copy (main/sync.ts): 'new' entries are safe updates (Pull, Pull all, moodboard
// auto-pull); 'conflict' entries need a choice (Take theirs / Keep mine); 'older' ones are behind us.
import { create } from 'zustand'
import { apply, diff, type Op } from '@shared/patch'
import type { CollabFile, CollabPeer, CollabPresence, CollabStatus, CollabWelcome, Project, PullMode } from '@shared/types'
import { api, S, useStore } from './store'

export interface LogEntry {
  id: number
  at: number
  text?: string
  by?: string
  file?: CollabFile
  state?: 'new' | 'same' | 'older' | 'conflict' | 'pulling' | 'pulled' | 'failed' | 'old'
  error?: string
  progress?: number
}

interface CollabState {
  status: CollabStatus
  presence: Record<string, CollabPresence>
  log: LogEntry[]
  autoPullMood: boolean
  busy: string
}

const OFF: CollabStatus = { state: 'off', role: null, code: null, addresses: [], me: null, peers: [] }
const AUTO_MOOD_MAX = 25 * 1024 * 1024
let logN = 0

export const useCollab = create<CollabState>(() => ({
  status: OFF,
  presence: {},
  log: [],
  autoPullMood: localStorage.getItem('collabAutoMood') !== '0',
  busy: ''
}))
const CS = () => useCollab.getState()

export const inSession = () => ['live', 'reconnecting', 'connecting'].includes(CS().status.state) && active
export const peerById = (id: string): CollabPeer | undefined => CS().status.peers.find((p) => p.id === id)

// ---------------------------------------------------------------- the sync engine
let active = false
let sessionDir: string | null = null
let confirmed: Project | null = null
let pending: { cseq: number; ops: Op[] }[] = []
let cseq = 0
let last: Project | null = null
let applying = false

function begin(dir: string, project: Project) {
  active = true
  sessionDir = dir
  confirmed = project
  last = project
  pending = []
}
function stop() {
  active = false
  sessionDir = null
  confirmed = last = null
  pending = []
}

/** Put a booklet that came from the session into the store (no ops sent back), rebasing the undo history by `ops`. */
function setRemote(project: Project, ops: Op[] | null) {
  applying = true
  try {
    const st = S()
    useStore.setState({
      project,
      past: ops ? st.past.map((x) => apply(x, ops)) : [],
      future: ops ? st.future.map((x) => apply(x, ops)) : [],
      dirty: true
    })
  } finally {
    applying = false
  }
  last = project
  if (ops?.some((o) => o.p[0] === 'moodboard')) thumbsSoon()
}

let thumbTimer: ReturnType<typeof setTimeout> | null = null
function thumbsSoon() {
  if (thumbTimer) clearTimeout(thumbTimer)
  thumbTimer = setTimeout(() => void import('./moodboard').then((M) => M.ensureThumbs()), 600)
}

useStore.subscribe((s, prev) => {
  if (!active) return
  if (s.dir !== sessionDir) {
    // another booklet was opened, or this one closed
    void leave('You left the session (the booklet was closed)')
    return
  }
  if (s.project !== prev.project && !applying && s.project && last) {
    const ops = diff(last, s.project)
    last = s.project
    if (ops.length) {
      const c = ++cseq
      pending.push({ cseq: c, ops })
      api.collab.op(c, ops)
    }
  }
  if (s.selection !== prev.selection || s.view !== prev.view || s.moodSel !== prev.moodSel) presenceSoon()
})

let presTimer: ReturnType<typeof setTimeout> | null = null
function presenceSoon() {
  if (presTimer) return
  presTimer = setTimeout(() => {
    presTimer = null
    if (!active) return
    const s = S()
    api.collab.presence({ leafId: s.selection.leafId, side: s.selection.side, view: s.view, mood: s.moodSel.length ? s.moodSel.slice(0, 20) : undefined })
  }, 150)
}

function onOp(from: string, c: number, ops: Op[]) {
  if (!active || !confirmed) return
  confirmed = apply(confirmed, ops)
  if (from === CS().status.me?.id) {
    pending = pending.filter((p) => p.cseq > c)
    return
  }
  const local = pending.reduce((acc, p) => apply(acc, p.ops), confirmed)
  setRemote(local, ops)
}

function onRewelcome(w: CollabWelcome) {
  if (!active) return
  confirmed = w.project
  const local = pending.reduce((acc, p) => apply(acc, p.ops), confirmed)
  const cur = S().project
  setRemote(local, cur ? diff(cur, local) : null)
  for (const p of pending) api.collab.op(p.cseq, p.ops)
  useCollab.setState({ presence: w.presence ?? {} })
}

// ---------------------------------------------------------------- the log
function addLog(e: Omit<LogEntry, 'id' | 'at'> & { at?: number }) {
  const entry: LogEntry = { id: ++logN, at: Date.now(), ...e }
  useCollab.setState({ log: [entry, ...CS().log].slice(0, 300) })
  return entry
}
function patchLog(id: number, patch: Partial<LogEntry>) {
  useCollab.setState({ log: CS().log.map((l) => (l.id === id ? { ...l, ...patch } : l)) })
}

const stateOf = (f: CollabFile): LogEntry['state'] =>
  f.mine || f.relation === 'same' ? 'same' : f.relation === 'older' ? 'older' : f.relation === 'conflict' ? 'conflict' : 'new'

function onFile(f: CollabFile) {
  // a newer save of the same file by someone else makes the older entries not worth pulling; a save of yours turns
  // them into conflicts (taking theirs now would lose what you just saved)
  const open = (l: LogEntry) => l.state === 'new' || l.state === 'failed' || (!f.mine && l.state === 'conflict')
  const log = CS().log.map((l) =>
    l.file?.path === f.path && !l.file.mine && open(l)
      ? f.mine
        ? { ...l, state: 'conflict' as const, error: 'you saved your own version after theirs' }
        : { ...l, state: 'old' as const }
      : l
  )
  useCollab.setState({ log })
  const e = addLog({ file: f, by: f.mine ? 'You' : f.by, state: stateOf(f) })
  if (e.state === 'new' && f.path.startsWith('moodboard/') && f.hash && CS().autoPullMood && f.size <= AUTO_MOOD_MAX) void pull(e.id)
}

api.collab.onEvent((e) => {
  switch (e.t) {
    case 'status': {
      const was = CS().status.state
      useCollab.setState({ status: e.status })
      if (e.status.state === 'ended' && active) {
        stop()
        if (e.status.message) addLog({ text: e.status.message })
        S().toast(e.status.message || 'The session ended')
      }
      if (e.status.state === 'reconnecting' && was === 'live') addLog({ text: e.status.message || 'Lost the connection' })
      break
    }
    case 'op':
      onOp(e.from, e.cseq, e.ops)
      break
    case 'presence': {
      const presence = { ...CS().presence }
      if (e.p) presence[e.id] = e.p
      else delete presence[e.id]
      useCollab.setState({ presence })
      break
    }
    case 'file':
      onFile(e.file)
      break
    case 'progress': {
      const l = CS().log.find((x) => x.file?.path === e.path && x.state === 'pulling')
      if (l) patchLog(l.id, { progress: e.total ? e.got / e.total : 0 })
      break
    }
    case 'rewelcome':
      onRewelcome(e.welcome)
      break
    case 'log':
      addLog({ text: e.text, by: e.by })
      break
  }
})

// ---------------------------------------------------------------- actions
const msg = (e: unknown) => (e instanceof Error ? e.message.replace(/^Error invoking remote method '[^']+': (Error: )?/, '') : String(e))

/** Host a session for the open booklet. */
export async function start(opts: { direct?: boolean; port?: number } = {}) {
  const { dir, project } = S()
  if (!dir || !project) throw new Error('Open a booklet first')
  if (inSession()) throw new Error('Already in a session')
  useCollab.setState({ busy: 'Announcing the code…', log: [], presence: {} })
  try {
    const status = await api.collab.host(dir, project, opts)
    begin(dir, project)
    useCollab.setState({ status })
    addLog({ text: 'Session started. Share the code to let people in' })
    presenceSoon()
    return status
  } catch (e) {
    throw new Error(msg(e))
  } finally {
    useCollab.setState({ busy: '' })
  }
}

/**
 * Join a session. With a booklet open, it must be the same booklet (its copy is saved as a version first, then it
 * follows the host). With none open, a folder is made for it (parentDir, else a dialog).
 */
export async function join(code: string, address?: string, parentDir?: string) {
  if (inSession()) throw new Error('Already in a session: leave it first')
  const open = S().project
  useCollab.setState({ busy: address ? `Connecting to ${address}…` : 'Looking for the session…', log: [], presence: {} })
  try {
    const w = await api.collab.join(code, { address: address?.trim() || undefined, bookletId: open?.createdAt ?? null })
    let dir = S().dir
    if (!open || !dir) {
      const r = await api.collab.place(w.project, parentDir)
      if (!r) {
        await api.collab.leave()
        return null
      }
      const C = await import('./commands')
      dir = await C.openResult(r)
      if (!dir) return null
    } else {
      try {
        const C = await import('./commands')
        await C.saveNow()
        const st = await api.versions.status(dir)
        const host = w.peers.find((p) => p.host)?.name ?? 'the host'
        if (st.initialized) await api.versions.save(dir, `Before joining ${host}'s live session`)
      } catch {
        /* history is optional */
      }
    }
    begin(dir, w.project)
    setRemote(w.project, null)
    useCollab.setState({ presence: w.presence ?? {}, status: await api.collab.status() })
    addLog({ text: `Joined ${w.peers.find((p) => p.host)?.name ?? 'the host'}'s session` })
    await api.collab.attach(dir)
    presenceSoon()
    void import('./moodboard').then((M) => M.ensureThumbs())
    return dir
  } catch (e) {
    throw new Error(msg(e))
  } finally {
    useCollab.setState({ busy: '' })
  }
}

export async function leave(note?: string) {
  const wasActive = active
  stop()
  await api.collab.leave()
  if (wasActive) addLog({ text: note ?? 'You left the session' })
}

/**
 * Take the file of a log entry. safe: only when it is a plain update (else the entry turns into a conflict);
 * theirs: replace yours (kept in .booklet/replaced/); mine: keep yours (theirs goes to .booklet/conflicts/) and offer
 * yours to everyone as the newer one.
 */
export async function pull(id: number, mode: PullMode = 'safe') {
  const e = CS().log.find((l) => l.id === id)
  if (!e?.file || e.state === 'pulling') return
  const was = e.state
  patchLog(id, { state: 'pulling', progress: 0, error: undefined })
  try {
    const r = await api.collab.pull(e.file.path, e.file.hash, e.file.size, mode)
    patchLog(id, mode === 'mine' ? { state: 'old', error: undefined, progress: undefined } : { state: 'pulled', progress: 1 })
    if (mode === 'mine') addLog({ text: `Kept your ${e.file.path}${r.asideAt ? `; ${e.file.by}'s copy is in ${r.asideAt}` : ''}` })
    if (e.file.path.startsWith('moodboard/')) thumbsSoon()
    if (r.openInEditor && mode !== 'mine')
      S().toast(`${e.file.path} is open in your editor: close it there without saving (or reopen it), or your next save will overwrite ${e.file.by}'s version`, 'error')
  } catch (err) {
    const m = msg(err)
    if (m.startsWith('CONFLICT: ')) {
      patchLog(id, { state: 'conflict', error: m.slice(10), progress: undefined })
      throw new Error(`${e.file.path}: ${m.slice(10)}`)
    }
    if (m.startsWith('OLDER: ')) return void patchLog(id, { state: 'older', error: undefined, progress: undefined })
    patchLog(id, { state: was === 'conflict' ? 'conflict' : 'failed', error: m })
    throw new Error(`${e.file.path}: ${m}`)
  }
}

/** Entries you could pull safely: the latest announcement of each file, not yours, an update of your copy. */
export const pullable = (log = CS().log) => log.filter((l) => l.file && (l.state === 'new' || l.state === 'failed'))
/** Entries that need a choice: both copies have changes the other lacks. */
export const conflicts = (log = CS().log) => log.filter((l) => l.file && l.state === 'conflict')

/** Pull every safe update. Conflicts are left alone (and counted). */
export async function pullAll() {
  const list = pullable()
  let ok = 0
  const errors: string[] = []
  for (const l of list) {
    try {
      await pull(l.id)
      ok++
    } catch (e) {
      if (CS().log.find((x) => x.id === l.id)?.state !== 'conflict') errors.push(msg(e))
    }
  }
  return { pulled: ok, failed: errors, conflicts: conflicts().length }
}

export function setAutoPullMood(on: boolean) {
  localStorage.setItem('collabAutoMood', on ? '1' : '0')
  useCollab.setState({ autoPullMood: on })
}
