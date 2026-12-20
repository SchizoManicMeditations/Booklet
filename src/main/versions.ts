// Version history for a booklet folder: a small content-addressed store, like git without a server.
//
//   .versions/objects/ab/cdef…   file contents by sha256 (an unchanged 20 MB PSD is stored once)
//   .versions/commits/<id>.json  { parents, branch, author, message, time, tree: { path: hash } }
//   .versions/refs.json          { current, branches: { name: { head, author, createdAt, base, note } } }
//   .versions/index.json         hash cache by path + size + mtime, so status doesn't re-read every PSD
//
// Tracked: booklet.json, faces/**, moodboard/**. Caches (.booklet/) and the store itself are not.
// Variations are branches. They travel between people as packs (one file): exportPack / importPack.
import { createHash } from 'node:crypto'
import { createReadStream, createWriteStream, existsSync } from 'node:fs'
import * as fs from 'node:fs/promises'
import * as path from 'node:path'
import type { BranchInfo, CommitInfo, PackSummary, VersionStatus } from '@shared/types'

const VDIR = '.versions'
const TRACKED = /^(booklet\.json|faces\/.+|moodboard\/.+)$/
const IGNORED = /(\.tmp-[\d-]+|~|\.swp|\.part|\.DS_Store|Thumbs\.db)$/
const MAIN = 'main'
const MAGIC = 'BKPACK1\n'

export interface Commit extends CommitInfo {
  tree: Record<string, string>
}
interface Refs {
  current: string
  branches: Record<string, Omit<BranchInfo, 'name'>>
  /** Heads that went out or came in through a pack: the team has them, so later packs stop there. */
  shared?: string[]
}
type Index = Record<string, { size: number; mtimeMs: number; hash: string }>

const sha = (b: Buffer | string) => createHash('sha256').update(b).digest('hex')

let tmpN = 0
async function writeAtomic(abs: string, data: string | Buffer) {
  await fs.mkdir(path.dirname(abs), { recursive: true })
  const tmp = `${abs}.tmp-${process.pid}-${++tmpN}`
  await fs.writeFile(tmp, data)
  await fs.rename(tmp, abs)
}
async function readJson<T>(abs: string, def: T): Promise<T> {
  try {
    return JSON.parse(await fs.readFile(abs, 'utf8')) as T
  } catch {
    return def
  }
}

export class VersionStore {
  constructor(readonly dir: string) {}
  private p = (...s: string[]) => path.join(this.dir, VDIR, ...s)
  private objPath = (h: string) => this.p('objects', h.slice(0, 2), h.slice(2))

  // ------------------------------------------------------------ refs and commits
  async refs(): Promise<Refs> {
    return readJson<Refs>(this.p('refs.json'), { current: MAIN, branches: {} })
  }
  private async saveRefs(r: Refs) {
    await writeAtomic(this.p('refs.json'), JSON.stringify(r, null, 2))
  }
  async commit(id: string): Promise<Commit> {
    const c = await readJson<Commit | null>(this.p('commits', id + '.json'), null)
    if (!c) throw new Error(`Version ${id} is not in this booklet's history`)
    return c
  }
  hasCommit = (id: string) => existsSync(this.p('commits', id + '.json'))
  hasObject = (h: string) => existsSync(this.objPath(h))
  async blob(h: string): Promise<Buffer> {
    if (!this.hasObject(h)) throw new Error(`File ${h.slice(0, 10)} is missing from the history (ask for a full pack)`)
    return fs.readFile(this.objPath(h))
  }
  private async putObject(buf: Buffer, h = sha(buf)) {
    if (!this.hasObject(h)) await writeAtomic(this.objPath(h), buf)
    return h
  }
  private async putCommit(c: Omit<Commit, 'id'>): Promise<Commit> {
    const id = sha(JSON.stringify(c)).slice(0, 16)
    const full = { id, ...c }
    await writeAtomic(this.p('commits', id + '.json'), JSON.stringify(full))
    return full
  }

  /** Every commit reachable from the heads, newest first. */
  async walk(heads: string[], stopAt: Set<string> = new Set()): Promise<Commit[]> {
    const seen = new Set<string>()
    const out: Commit[] = []
    const todo = [...heads]
    while (todo.length) {
      const id = todo.pop()!
      if (seen.has(id) || stopAt.has(id) || !this.hasCommit(id)) continue
      seen.add(id)
      const c = await this.commit(id)
      out.push(c)
      todo.push(...c.parents)
    }
    return out.sort((a, b) => b.time - a.time)
  }
  async ancestors(id: string) {
    return new Set((await this.walk([id])).map((c) => c.id))
  }

  // ------------------------------------------------------------ working tree
  /** Hash every tracked file (cached by size + mtime). */
  async workingTree(): Promise<Record<string, string>> {
    const idx = await readJson<Index>(this.p('index.json'), {})
    const next: Index = {}
    const tree: Record<string, string> = {}
    const visit = async (rel: string) => {
      const abs = path.join(this.dir, rel)
      let entries: import('node:fs').Dirent[]
      try {
        entries = await fs.readdir(abs, { withFileTypes: true })
      } catch {
        return
      }
      for (const e of entries) {
        const r = rel ? `${rel}/${e.name}` : e.name
        if (e.isDirectory()) {
          if (r === VDIR || r === '.booklet' || r.startsWith('.git')) continue
          if (!rel || r.startsWith('faces') || r.startsWith('moodboard')) await visit(r)
        } else if (e.isFile() && TRACKED.test(r) && !IGNORED.test(r)) {
          const st = await fs.stat(path.join(this.dir, r))
          const hit = idx[r]
          const hash = hit && hit.size === st.size && hit.mtimeMs === st.mtimeMs ? hit.hash : sha(await fs.readFile(path.join(this.dir, r)))
          next[r] = { size: st.size, mtimeMs: st.mtimeMs, hash }
          tree[r] = hash
        }
      }
    }
    await visit('')
    await writeAtomic(this.p('index.json'), JSON.stringify(next))
    return tree
  }

  async status(): Promise<VersionStatus> {
    const refs = await this.refs()
    const head = refs.branches[refs.current]?.head ?? null
    const base = head ? (await this.commit(head)).tree : {}
    const work = await this.workingTree()
    const changed: VersionStatus['changed'] = []
    for (const [f, h] of Object.entries(work)) if (base[f] !== h) changed.push({ path: f, kind: base[f] ? 'modified' : 'added' })
    for (const f of Object.keys(base)) if (!(f in work)) changed.push({ path: f, kind: 'deleted' })
    return {
      initialized: !!head,
      current: refs.current,
      head,
      branches: Object.entries(refs.branches).map(([name, b]) => ({ name, ...b })),
      changed
    }
  }

  // ------------------------------------------------------------ save, branch, switch
  /** Save a version of the working tree on the current variation. null when nothing changed. */
  async save(message: string, author: string, opts: { allowEmpty?: boolean } = {}): Promise<Commit | null> {
    const refs = await this.refs()
    const name = refs.current
    const head = refs.branches[name]?.head ?? null
    const parent = head ? await this.commit(head) : null
    const tree = await this.workingTree()
    if (!tree['booklet.json']) throw new Error('No booklet.json to save')
    const same = parent && Object.keys(tree).length === Object.keys(parent.tree).length && Object.entries(tree).every(([f, h]) => parent.tree[f] === h)
    if (same && !opts.allowEmpty) return null
    // store the contents of new / changed files
    for (const [f, h] of Object.entries(tree)) {
      if (this.hasObject(h)) continue
      const buf = await fs.readFile(path.join(this.dir, f))
      // the file changed while we were looking: store what is there now
      tree[f] = await this.putObject(buf)
    }
    const c = await this.putCommit({ parents: head ? [head] : [], branch: name, author, message: message.trim() || 'Saved', time: Date.now(), tree })
    refs.branches[name] = { ...(refs.branches[name] ?? { author, createdAt: c.time, base: null }), head: c.id }
    await this.saveRefs(refs)
    return c
  }

  /** Start a variation at a version (default: the current head) and make it current. Files are not touched. */
  async branch(name: string, author: string, from?: string, note?: string): Promise<BranchInfo> {
    const refs = await this.refs()
    name = name.trim()
    if (!name) throw new Error('Name the variation')
    if (refs.branches[name]) throw new Error(`There is already a variation "${name}"`)
    const head = from ?? refs.branches[refs.current]?.head
    if (!head) throw new Error('Save a version first')
    if (from) {
      // starting from an older version: the working tree must already match it
      const st = await this.status()
      if (st.changed.length) throw new Error('Save or discard your changes first')
      await this.writeTree((await this.commit(head)).tree)
    }
    refs.branches[name] = { head, author, createdAt: Date.now(), base: refs.current, note }
    refs.current = name
    await this.saveRefs(refs)
    return { name, ...refs.branches[name] }
  }

  async setBranchMeta(name: string, patch: { note?: string; rename?: string }) {
    const refs = await this.refs()
    const b = refs.branches[name]
    if (!b) throw new Error(`No variation "${name}"`)
    if (patch.note !== undefined) b.note = patch.note
    if (patch.rename && patch.rename !== name) {
      if (refs.branches[patch.rename]) throw new Error(`There is already a variation "${patch.rename}"`)
      refs.branches[patch.rename] = b
      delete refs.branches[name]
      for (const x of Object.values(refs.branches)) if (x.base === name) x.base = patch.rename
      if (refs.current === name) refs.current = patch.rename
    }
    await this.saveRefs(refs)
  }

  async deleteBranch(name: string) {
    const refs = await this.refs()
    if (refs.current === name) throw new Error('Switch to another variation first')
    if (!refs.branches[name]) throw new Error(`No variation "${name}"`)
    delete refs.branches[name]
    await this.saveRefs(refs)
  }

  /** Make the working folder match a tree: write what differs, remove tracked files that aren't in it. */
  async writeTree(tree: Record<string, string>) {
    const work = await this.workingTree()
    const missing = Object.values(tree).filter((h) => !this.hasObject(h))
    if (missing.length) throw new Error(`${missing.length} file(s) of that version are missing here (ask for a full pack)`)
    for (const [f, h] of Object.entries(tree)) if (work[f] !== h) await writeAtomic(path.join(this.dir, f), await this.blob(h))
    for (const f of Object.keys(work)) if (!(f in tree)) await fs.rm(path.join(this.dir, f), { force: true })
    await this.workingTree() // refresh the index with the new mtimes
  }

  /** Switch variation. The caller saves (or the user discards) changes first. */
  async switchTo(name: string, force = false) {
    const refs = await this.refs()
    const b = refs.branches[name]
    if (!b) throw new Error(`No variation "${name}"`)
    if (!force && (await this.status()).changed.length) throw new Error('Save a version first: there are unsaved changes')
    await this.writeTree((await this.commit(b.head)).tree)
    refs.current = name
    await this.saveRefs(refs)
  }

  /** Put an old version's files back in the working folder (on the current variation, as changes to save). */
  async restore(id: string) {
    await this.writeTree((await this.commit(id)).tree)
  }

  /** Throw away unsaved changes. */
  async discard() {
    const st = await this.status()
    if (!st.head) throw new Error('Nothing saved yet')
    await this.writeTree((await this.commit(st.head)).tree)
  }

  // ------------------------------------------------------------ packs
  /**
   * Write a pack: the versions of the given variations plus the files they need.
   * full = everything (to start a teammate). Otherwise only what is new since each variation split off from the one it
   * was started from: the receiver is expected to have that.
   */
  async exportPack(out: string, names: string[], full: boolean, author: string): Promise<PackSummary> {
    const refs = await this.refs()
    if (!names.length) names = [refs.current]
    for (const n of names) if (!refs.branches[n]) throw new Error(`No variation "${n}"`)
    const heads = names.map((n) => refs.branches[n].head)
    const stop = new Set<string>()
    if (!full) {
      // stop at versions the receiver already has: everything exchanged before, and the variations these started from
      const bases = [...new Set(names.map((n) => refs.branches[n].base).filter((b): b is string => !!b && !!refs.branches[b] && !names.includes(b)))]
      for (const h of [...bases.map((b) => refs.branches[b].head), ...(refs.shared ?? [])]) if (this.hasCommit(h)) for (const id of await this.ancestors(h)) stop.add(id)
    }
    const commits = await this.walk(heads, stop)
    if (!commits.length) throw new Error('Nothing new to send: those variations have no versions of their own yet')
    // files: everything the included versions use, minus what the boundary versions already had
    const have = new Set<string>()
    if (!full) for (const c of commits) for (const p of c.parents) if (stop.has(p)) for (const h of Object.values((await this.commit(p)).tree)) have.add(h)
    const objects = [...new Set(commits.flatMap((c) => Object.values(c.tree)))].filter((h) => !have.has(h))
    const sizes: number[] = []
    for (const h of objects) sizes.push((await fs.stat(this.objPath(h))).size)
    const root = (await this.walk(heads)).at(-1)!.id
    const header = {
      root,
      by: author,
      at: Date.now(),
      full,
      project: await this.projectName(),
      branches: Object.fromEntries(names.map((n) => [n, refs.branches[n]])),
      commits,
      objects: objects.map((h, i) => ({ h, n: sizes[i] }))
    }
    const hb = Buffer.from(JSON.stringify(header))
    const len = Buffer.alloc(4)
    len.writeUInt32BE(hb.length)
    await fs.mkdir(path.dirname(out), { recursive: true })
    const ws = createWriteStream(out + '.part')
    const write = (b: Buffer | string) => new Promise<void>((res, rej) => (ws.write(b, (e) => (e ? rej(e) : res())), undefined))
    await write(MAGIC)
    await write(len)
    await write(hb)
    for (const h of objects) for await (const chunk of createReadStream(this.objPath(h))) await write(chunk as Buffer)
    await new Promise<void>((res, rej) => ws.end((e?: Error | null) => (e ? rej(e) : res())))
    await fs.rename(out + '.part', out)
    refs.shared = [...new Set([...(refs.shared ?? []), ...heads])].slice(-200)
    await this.saveRefs(refs)
    const bytes = (await fs.stat(out)).size
    return { path: out, variations: names, versions: commits.length, files: objects.length, bytes, full, project: header.project }
  }

  private async projectName() {
    try {
      return (JSON.parse(await fs.readFile(path.join(this.dir, 'booklet.json'), 'utf8')) as { name?: string }).name ?? ''
    } catch {
      return ''
    }
  }

  /** Read a pack's header without importing it. */
  static async peek(file: string) {
    const fh = await fs.open(file, 'r')
    try {
      const head = Buffer.alloc(MAGIC.length + 4)
      await fh.read(head, 0, head.length, 0)
      if (head.subarray(0, MAGIC.length).toString() !== MAGIC) throw new Error('Not a booklet pack')
      const n = head.readUInt32BE(MAGIC.length)
      const hb = Buffer.alloc(n)
      await fh.read(hb, 0, n, head.length)
      return { header: JSON.parse(hb.toString()) as PackHeader, dataAt: head.length + n }
    } finally {
      await fh.close()
    }
  }

  /** The id of this booklet's first version (packs must share it). */
  async root(): Promise<string | null> {
    const refs = await this.refs()
    const heads = Object.values(refs.branches).map((b) => b.head)
    if (!heads.length) return null
    return (await this.walk(heads)).at(-1)!.id
  }

  /**
   * Bring in a pack's versions and variations. Existing variations move forward when the pack only adds to them;
   * when both sides changed, the incoming one is kept beside it as "<name> (<who>)".
   */
  async importPack(file: string): Promise<{ variations: { name: string; as: string; status: 'new' | 'updated' | 'same' | 'renamed' }[]; versions: number; files: number }> {
    const { header, dataAt } = await VersionStore.peek(file)
    const myRoot = await this.root()
    if (myRoot && myRoot !== header.root) throw new Error(`This pack belongs to a different booklet ("${header.project}"). Open it as a new booklet instead`)
    // the pack's oldest versions must sit on versions we have
    const inPack = new Set(header.commits.map((c) => c.id))
    const need = header.commits.flatMap((c) => c.parents).filter((p) => !inPack.has(p) && !this.hasCommit(p))
    if (need.length) throw new Error(`This pack builds on ${need.length} version(s) you don't have. Ask ${header.by} for a full pack`)
    // files
    const fh = await fs.open(file, 'r')
    let at = dataAt
    let files = 0
    try {
      for (const o of header.objects) {
        if (!this.hasObject(o.h)) {
          const buf = Buffer.alloc(o.n)
          await fh.read(buf, 0, o.n, at)
          if (sha(buf) !== o.h) throw new Error('The pack is damaged (a file does not match its checksum)')
          await writeAtomic(this.objPath(o.h), buf)
          files++
        }
        at += o.n
      }
    } finally {
      await fh.close()
    }
    let versions = 0
    for (const c of header.commits) {
      if (this.hasCommit(c.id)) continue
      await writeAtomic(this.p('commits', c.id + '.json'), JSON.stringify(c))
      versions++
    }
    const refs = await this.refs()
    const out: { name: string; as: string; status: 'new' | 'updated' | 'same' | 'renamed' }[] = []
    for (const [name, b] of Object.entries(header.branches)) {
      const mine = refs.branches[name]
      if (!mine) {
        refs.branches[name] = b
        out.push({ name, as: name, status: 'new' })
      } else if (mine.head === b.head || (await this.ancestors(mine.head)).has(b.head)) out.push({ name, as: name, status: 'same' })
      else if ((await this.ancestors(b.head)).has(mine.head)) {
        mine.head = b.head
        out.push({ name, as: name, status: 'updated' })
      } else {
        let as = `${name} (${header.by})`
        for (let i = 2; refs.branches[as] && refs.branches[as].head !== b.head; i++) as = `${name} (${header.by} ${i})`
        refs.branches[as] = { ...b, base: name }
        out.push({ name, as, status: 'renamed' })
      }
    }
    refs.shared = [...new Set([...(refs.shared ?? []), ...Object.values(header.branches).map((b) => b.head)])].slice(-200)
    if (!myRoot) refs.current = Object.keys(header.branches).includes(MAIN) ? MAIN : Object.keys(header.branches)[0]
    await this.saveRefs(refs)
    return { variations: out, versions, files }
  }
}

export interface PackHeader {
  root: string
  by: string
  at: number
  full: boolean
  project: string
  branches: Record<string, Omit<BranchInfo, 'name'>>
  commits: Commit[]
  objects: { h: string; n: number }[]
}
