// Which version of each shared file this folder last agreed with the session, so a pull never silently replaces work.
//
// For every file (faces/…, moodboard/…) the ledger keeps
//   base  the content this folder last had in common with the session (pulled, or our own save that went out)
//   mine  base is our own save (nobody has said they built on it yet)
//   seen  every content this folder has had for the file: a copy someone offers that is in here is OLDER than ours
//
// An offer of content R for a file we have as L is then one of
//   same      R = L
//   older     R is a version we had before: they are behind us, nothing to pull (we tell them about ours instead)
//   update    safe to take: we have no copy, or they built on exactly ours (parent = L), or ours is just a copy we
//             followed (L = base, not ours) and they did not start from a version older than it
//   conflict  both sides have changes the other lacks: ours was edited since we last synced (away), their save does
//             not build on our last save (both), they edited a copy older than ours (stale), or there is no shared
//             history yet (unknown: first join of a copy made before 0.4.3)
// Kept in .booklet/sync.json, per folder, so it outlives sessions and restarts.
import { existsSync, readFileSync } from 'node:fs'
import * as fs from 'node:fs/promises'
import * as path from 'node:path'

export type Relation = 'same' | 'older' | 'update' | 'conflict'
/** why a conflict is one */
export type ConflictWhy = 'both' | 'away' | 'stale' | 'unknown'

interface Entry {
  base: string | null
  mine: boolean
  seen: string[]
}

const SEEN_MAX = 40
const FILE = path.join('.booklet', 'sync.json')

/**
 * Pure: how an offered copy (remote, null = they deleted it / don't have it) relates to ours (local, null = we have none).
 * parent = the content the offerer started from, when they said (live saves); undefined = unknown (a file list).
 */
export function classify(
  local: string | null,
  e: Entry | undefined,
  remote: string | null,
  parent?: string | null,
  inHistory?: (hash: string) => boolean
): { rel: Relation; why?: ConflictWhy } {
  if (remote === local) return { rel: 'same' }
  if (remote !== null && (e?.seen.includes(remote) || (!e && inHistory?.(remote)))) return { rel: 'older' }
  // getting a file we don't have destroys nothing
  if (local === null) return { rel: 'update' }
  if (parent !== undefined) {
    if (parent === local) return { rel: 'update' }
    if (parent === null) return { rel: 'conflict', why: 'both' }
    if (e?.seen.includes(parent)) return { rel: 'conflict', why: 'stale' }
  }
  if (!e) return { rel: 'conflict', why: 'unknown' }
  if (local !== e.base) return { rel: 'conflict', why: 'away' }
  if (!e.mine) return { rel: 'update' }
  return { rel: 'conflict', why: 'both' }
}

export class SyncLedger {
  private map: Record<string, Entry> = {}
  private timer: NodeJS.Timeout | null = null

  constructor(readonly dir: string) {
    try {
      const p = path.join(dir, FILE)
      if (existsSync(p)) {
        const j = JSON.parse(readFileSync(p, 'utf8'))
        if (j && typeof j.files === 'object') this.map = j.files
      }
    } catch {
      /* a damaged ledger only costs history: offers show as conflicts to resolve by hand */
    }
  }

  get(rel: string): Entry | undefined {
    return this.map[rel]
  }
  has(rel: string) {
    return rel in this.map
  }

  classify(rel: string, local: string | null, remote: string | null, parent?: string | null, inHistory?: (h: string) => boolean) {
    return classify(local, this.map[rel], remote, parent, inHistory)
  }

  /** This folder now agrees with the session on `hash` for rel (mine = it is our own save that went out). */
  synced(rel: string, hash: string | null, mine: boolean) {
    const e = this.map[rel] ?? { base: null, mine: false, seen: [] }
    e.base = hash
    e.mine = mine
    if (hash) this.remember(e, hash)
    this.map[rel] = e
    this.saveSoon()
  }

  /** Count `hash` as a version we have moved past (we kept ours over it, or replaced it). */
  superseded(rel: string, hash: string | null) {
    if (!hash) return
    const e = this.map[rel] ?? { base: null, mine: false, seen: [] }
    this.remember(e, hash)
    this.map[rel] = e
    this.saveSoon()
  }

  private remember(e: Entry, hash: string) {
    e.seen = [...e.seen.filter((h) => h !== hash), hash].slice(-SEEN_MAX)
  }

  private saveSoon() {
    if (this.timer) return
    this.timer = setTimeout(() => void this.flush(), 300)
  }
  async flush() {
    if (this.timer) clearTimeout(this.timer)
    this.timer = null
    const p = path.join(this.dir, FILE)
    try {
      await fs.mkdir(path.dirname(p), { recursive: true })
      const tmp = `${p}.tmp-${process.pid}`
      await fs.writeFile(tmp, JSON.stringify({ v: 1, files: this.map }))
      await fs.rename(tmp, p)
    } catch {
      /* best effort */
    }
  }
}
