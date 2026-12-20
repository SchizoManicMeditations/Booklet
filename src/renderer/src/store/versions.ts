// Versions and variations in the renderer: save / switch / restore, packs, and the diff + pick used by Compare.
// The history itself lives in main (src/main/versions.ts); this module keeps the open booklet in step with it.
import { create } from 'zustand'
import type { CommitInfo, Disc, FaceSide, Leaf, Material, Project, VersionStatus } from '@shared/types'
import { faceLabel, materialOf, sidecarPng, unfoldedWidth } from '../model/geometry'
import * as C from './commands'
import { api, S } from './store'

/** What the Versions tab shows. Refreshed after every versions action and when the tab opens. */
interface VState {
  status: VersionStatus | null
  log: CommitInfo[]
  busy: string | null
}
export const useVersions = create<VState>(() => ({ status: null, log: [], busy: null }))
const VS = () => useVersions.getState()

const dir = () => {
  const d = S().dir
  if (!d) throw new Error('No booklet is open')
  return d
}

export async function refresh() {
  const d = S().dir
  if (!d) return
  const [status, log] = await Promise.all([api.versions.status(d), api.versions.log(d)])
  if (S().dir === d) useVersions.setState({ status, log })
}

/** Run a versions action with a busy label; errors become toasts (and are rethrown for MCP). */
async function busy<T>(label: string, fn: () => Promise<T>): Promise<T> {
  useVersions.setState({ busy: label })
  try {
    return await fn()
  } finally {
    useVersions.setState({ busy: null })
    void refresh()
  }
}

/** Reload the booklet from disk after files were swapped underneath it (switch, restore, pick). */
async function reopen() {
  const d = dir()
  const keep = { view: S().view, layout2d: S().layout2d, flip: S().flip, sel: S().selection }
  await C.openResult(await api.project.open(d))
  S().set('view', keep.view)
  S().set('flip', Math.min(keep.flip, S().project!.leaves.length))
  if (S().project!.leaves.some((l) => l.id === keep.sel.leafId)) S().select(keep.sel)
}

// ------------------------------------------------------------------ save / switch / restore

/** Save a version of the booklet (booklet.json, PSDs, moodboard) on the current variation. */
export async function saveVersion(message: string, allowEmpty = false) {
  return busy('Saving version…', async () => {
    await C.saveNow()
    const c = await api.versions.save(dir(), message, allowEmpty)
    S().toast(c ? `Saved version "${c.message}"` : 'Nothing changed since the last version')
    return c
  })
}

/** Unsaved changes are kept as a version before anything replaces files. */
async function keepChanges(why: string) {
  await C.saveNow()
  const st = await api.versions.status(dir())
  if (st.initialized && st.changed.length) await api.versions.save(dir(), why)
  else if (!st.initialized) await api.versions.save(dir(), 'First version')
}

export async function newVariation(name: string, note?: string, from?: string) {
  return busy('Starting variation…', async () => {
    await keepChanges(`Before starting "${name}"`)
    const b = await api.versions.branch(dir(), name, from, note)
    if (from) await reopen()
    S().toast(`Now working on "${b.name}"`)
    return b
  })
}

export async function switchVariation(name: string) {
  return busy(`Switching to ${name}…`, async () => {
    if (VS().status?.current === name) return
    await keepChanges(`Before switching to "${name}"`)
    await api.versions.switchTo(dir(), name)
    await reopen()
    S().toast(`Switched to "${name}"`)
  })
}

/** Bring back an old version's files on the current variation (saved as a new version, so nothing is lost). */
export async function restoreVersion(c: CommitInfo) {
  return busy('Restoring…', async () => {
    await keepChanges(`Before restoring "${c.message}"`)
    await api.versions.restore(dir(), c.id)
    await reopen()
    await C.saveNow()
    await api.versions.save(dir(), `Restored "${c.message}" (${new Date(c.time).toLocaleString()})`)
    S().toast(`Restored "${c.message}"`)
  })
}

export async function discardChanges() {
  const ok = await api.dialog.confirm('Discard unsaved changes?', 'The booklet and its PSDs go back to the last saved version.', 'Discard')
  if (!ok) return false
  return busy('Discarding…', async () => {
    await api.versions.discard(dir())
    await reopen()
    return true
  })
}

// ------------------------------------------------------------------ packs

export async function exportPack(names: string[], full = false, out?: string) {
  return busy('Writing pack…', async () => {
    await keepChanges('Before sending')
    const r = await api.versions.exportPack(dir(), names, full, out)
    if (r) S().toast(`Pack saved: ${r.versions} versions, ${(r.bytes / 1e6).toFixed(1)} MB`)
    return r
  })
}

export async function importPack(file?: string) {
  return busy('Reading pack…', async () => {
    const r = await api.versions.importPack(dir(), file)
    if (r) {
      const names = r.variations.map((v) => (v.status === 'renamed' ? `${v.as}` : `${v.name} (${v.status})`)).join(', ')
      S().toast(`Imported ${r.versions} versions: ${names}`)
    }
    return r
  })
}

/** A teammate's first pack: new folder, then open it. */
export async function openPack(file?: string, parentDir?: string) {
  const r = await api.versions.openPack(file, parentDir)
  if (!r) return null
  await C.openResult(r)
  void refresh()
  return r.dir
}

// ------------------------------------------------------------------ reading other versions

export interface Side {
  /** 'work' = the folder as it is now (unsaved changes included). */
  id: string
  label: string
  project: Project
  /** path → content hash (work: hashes of the folder files) */
  tree: Record<string, string>
}

const projCache = new Map<string, { project: Project; tree: Record<string, string> }>()

/** A version's booklet and file tree. 'work' reads the folder; a variation name means its latest version. */
export async function loadSide(ref: string): Promise<Side> {
  const d = dir()
  const st = await api.versions.status(d)
  if (ref === 'work') {
    await C.saveNow()
    const head = st.head ? await api.versions.tree(d, st.head) : {}
    // the working tree: the head's hashes, with changed files marked so they always count as different
    const tree = { ...head }
    for (const ch of st.changed) {
      if (ch.kind === 'deleted') delete tree[ch.path]
      else tree[ch.path] = `work:${ch.path}`
    }
    return { id: 'work', label: `${st.current} (now)`, project: structuredClone(S().project!), tree }
  }
  const branch = st.branches.find((b) => b.name === ref)
  const id = branch ? branch.head : ref
  const hit = projCache.get(id)
  const label = branch ? branch.name : (useVersions.getState().log.find((c) => c.id === id)?.message ?? id.slice(0, 8))
  if (hit) return { id, label, ...hit }
  const tree = await api.versions.tree(d, id)
  const project = JSON.parse(new TextDecoder().decode(await api.versions.blob(d, tree['booklet.json']))) as Project
  projCache.set(id, { project, tree })
  return { id, label, project, tree }
}

/** Preview image of any PSD in the history (rendered once per file content, cached in .versions/previews). */
const previewJobs = new Map<string, Promise<string | null>>()
export function versionPreview(hash: string, source: import('@shared/types').FaceSource = 'auto'): Promise<string | null> {
  if (hash.startsWith('work:')) return Promise.resolve(null)
  const key = hash
  const hit = previewJobs.get(key)
  if (hit) return hit
  const job = (async () => {
    const d = dir()
    const rel = `.versions/previews/${hash}.png`
    const [st] = await api.fs.stat(d, [rel])
    if (!st.exists) {
      const psd = await api.versions.blob(d, hash)
      const png = await C.renderPsd(psd, source)
      await api.fs.write(d, rel, png)
    }
    const enc = btoa(unescape(encodeURIComponent(d))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
    return `bkt://vpreview/${enc}/${hash}.png`
  })().catch(() => null)
  previewJobs.set(key, job)
  return job
}

// ------------------------------------------------------------------ diff

export type DiffKind = 'added' | 'removed' | 'changed'
export interface FaceDiff {
  leafId: string
  side: FaceSide
  label: string
  /** PSD hashes (null = none) */
  a: string | null
  b: string | null
  status: [string, string]
}
export interface ItemDiff {
  kind: 'leaf' | 'disc' | 'material' | 'binding' | 'order' | 'pocket'
  id: string
  change: DiffKind
  title: string
  details: string[]
}
export interface Diff {
  faces: FaceDiff[]
  items: ItemDiff[]
}

const leafSummary = (p: Project, l: Leaf) =>
  `${Math.round(unfoldedWidth(l))}×${Math.round(l.heightMm)}mm ${materialOf(p, l).name}${l.extraPanels.length ? ` · ${l.extraPanels.length + 1} panels` : ''}`

function leafChanges(pa: Project, a: Leaf, pb: Project, b: Leaf): string[] {
  const out: string[] = []
  if (a.name !== b.name) out.push(`name "${a.name}" → "${b.name}"`)
  if (a.widthMm !== b.widthMm || a.heightMm !== b.heightMm) out.push(`size ${a.widthMm}×${a.heightMm} → ${b.widthMm}×${b.heightMm}`)
  if (materialOf(pa, a).name !== materialOf(pb, b).name) out.push(`material ${materialOf(pa, a).name} → ${materialOf(pb, b).name}`)
  if (a.offsetYMm !== b.offsetYMm) out.push(`offset ${a.offsetYMm} → ${b.offsetYMm}`)
  if (a.punched !== b.punched) out.push(b.punched ? 'punched' : 'not punched')
  const j = (x: unknown) => JSON.stringify(x ?? null)
  if (j(a.extraPanels) !== j(b.extraPanels)) out.push(`foldout ${a.extraPanels.length + 1} → ${b.extraPanels.length + 1} panels`)
  if (j(a.cutouts) !== j(b.cutouts)) out.push(`cut-outs ${a.cutouts?.length ?? 0} → ${b.cutouts?.length ?? 0}`)
  if (j(a.shapes) !== j(b.shapes) || j(a.outline) !== j(b.outline)) out.push('die-cut shapes')
  if (j(a.tabs) !== j(b.tabs)) out.push(`tabs ${a.tabs?.length ?? 0} → ${b.tabs?.length ?? 0}`)
  const strip = (l: Leaf) => (l.pockets ?? []).map((k) => ({ ...k, face: { ...k.face, psd: null } }))
  if (j(strip(a)) !== j(strip(b))) out.push(`pockets ${a.pockets?.length ?? 0} → ${b.pockets?.length ?? 0}`)
  for (const side of ['front', 'back'] as FaceSide[]) {
    const na = a.faces[side].notes.length
    const nb = b.faces[side].notes.length
    if (j(a.faces[side].notes) !== j(b.faces[side].notes)) out.push(`${side} notes ${na} → ${nb}`)
  }
  return out
}

/** What B has that A doesn't: pages whose art differs, and structural changes. */
export function diff(A: Side, B: Side): Diff {
  const faces: FaceDiff[] = []
  const items: ItemDiff[] = []
  const pa = A.project
  const pb = B.project
  const byA = new Map(pa.leaves.map((l) => [l.id, l]))
  const byB = new Map(pb.leaves.map((l) => [l.id, l]))
  const h = (s: Side, psd: string | null) => (psd ? (s.tree[psd] ?? null) : null)
  for (const lb of pb.leaves) {
    const la = byA.get(lb.id)
    if (!la) {
      items.push({ kind: 'leaf', id: lb.id, change: 'added', title: lb.name, details: [leafSummary(pb, lb)] })
      continue
    }
    const ch = leafChanges(pa, la, pb, lb)
    if (ch.length) items.push({ kind: 'leaf', id: lb.id, change: 'changed', title: lb.name, details: ch })
    for (const side of ['front', 'back'] as FaceSide[]) {
      const fa = la.faces[side]
      const fb = lb.faces[side]
      const ha = h(A, fa.psd)
      const hb = h(B, fb.psd)
      if (ha !== hb || fa.status !== fb.status)
        faces.push({ leafId: lb.id, side, label: `${faceLabel(pb, lb.id, side)} ${lb.name} · ${side}`, a: ha, b: hb, status: [fa.status, fb.status] })
    }
    for (const k of lb.pockets ?? []) {
      const ka = la.pockets?.find((x) => x.id === k.id)
      const ha = h(A, ka?.face.psd ?? null)
      const hb = h(B, k.face.psd)
      if (ha !== hb) faces.push({ leafId: k.id, side: 'front', label: `${lb.name} · pocket ${k.name}`, a: ha, b: hb, status: [ka?.face.status ?? '—', k.face.status] })
    }
  }
  for (const la of pa.leaves) if (!byB.has(la.id)) items.push({ kind: 'leaf', id: la.id, change: 'removed', title: la.name, details: [leafSummary(pa, la)] })
  const order = (p: Project) => p.leaves.filter((l) => byA.has(l.id) && byB.has(l.id)).map((l) => l.id).join()
  if (order(pa) !== order(pb)) items.push({ kind: 'order', id: 'order', change: 'changed', title: 'Page order', details: ['leaves are in a different order'] })
  // discs
  const da = new Map((pa.discs ?? []).map((d) => [d.id, d]))
  for (const d of pb.discs ?? []) {
    const x = da.get(d.id)
    if (!x) items.push({ kind: 'disc', id: d.id, change: 'added', title: d.name, details: [`Ø${d.diameterMm}`] })
    else {
      const strip = (y: Disc) => JSON.stringify({ ...y, face: { ...y.face, psd: null, notes: [] } })
      if (strip(x) !== strip(d)) items.push({ kind: 'disc', id: d.id, change: 'changed', title: d.name, details: ['zones, finish or holder'] })
      const ha = h(A, x.face.psd)
      const hb = h(B, d.face.psd)
      if (ha !== hb || x.face.status !== d.face.status) faces.push({ leafId: d.id, side: 'front', label: `${d.name} · label`, a: ha, b: hb, status: [x.face.status, d.face.status] })
    }
  }
  for (const d of pa.discs ?? []) if (!(pb.discs ?? []).some((x) => x.id === d.id)) items.push({ kind: 'disc', id: d.id, change: 'removed', title: d.name, details: [] })
  // materials, binding
  const ma = new Map(pa.materials.map((m) => [m.id, m]))
  for (const m of pb.materials) {
    const x = ma.get(m.id)
    if (!x) items.push({ kind: 'material', id: m.id, change: 'added', title: m.name, details: [`${m.kind} ${m.gsm}gsm`] })
    else if (JSON.stringify(x) !== JSON.stringify(m)) items.push({ kind: 'material', id: m.id, change: 'changed', title: m.name, details: materialChanges(x, m) })
  }
  if (JSON.stringify(pa.binding) !== JSON.stringify(pb.binding)) items.push({ kind: 'binding', id: 'binding', change: 'changed', title: 'Ring binding', details: [`${pa.binding.positionsMm.length} → ${pb.binding.positionsMm.length} rings, Ø${pa.binding.innerDiameterMm} → Ø${pb.binding.innerDiameterMm}`] })
  return { faces, items }
}
function materialChanges(a: Material, b: Material) {
  const out: string[] = []
  for (const k of ['name', 'kind', 'gsm', 'thicknessMm', 'color', 'roughness', 'metalness', 'opacity', 'clearcoat', 'frost'] as const)
    if (a[k] !== b[k]) out.push(`${k} ${a[k] ?? '—'} → ${b[k] ?? '—'}`)
  if (JSON.stringify(a.print) !== JSON.stringify(b.print)) out.push('print settings')
  return out
}

// ------------------------------------------------------------------ pick

/** Copy files of a version into the folder (same paths). */
async function takeFiles(from: Side, paths: (string | null | undefined)[]) {
  const d = dir()
  for (const p of paths) {
    if (!p) continue
    for (const f of [p, sidecarPng(p)]) {
      const h = from.tree[f]
      if (!h || h.startsWith('work:')) continue
      await api.fs.write(d, f, await api.versions.blob(d, h))
    }
  }
}

/**
 * Take something from another version into the booklet as it is now: a face (art + status + notes), a whole leaf
 * (inserted where it sits there if it is new here), a disc, a material, the binding, or the page order.
 * Unsaved changes are saved as a version first, so taking is always reversible.
 */
export async function pick(from: Side, what: { kind: 'face'; id: string; side: FaceSide } | { kind: ItemDiff['kind']; id: string }) {
  return busy('Taking…', async () => {
    await keepChanges(`Before taking from "${from.label}"`)
    const pb = from.project
    const files: (string | null)[] = []
    let title = ''
    C.edit((p) => {
      if (what.kind === 'face') {
        const lb = pb.leaves.find((l) => l.id === what.id)
        const db = pb.discs?.find((x) => x.id === what.id)
        const kb = pb.leaves.flatMap((l) => l.pockets ?? []).find((x) => x.id === what.id)
        if (lb) {
          const l = p.leaves.find((x) => x.id === what.id)
          if (!l) throw new Error(`"${lb.name}" isn't in this version: take the whole leaf`)
          l.faces[what.side] = structuredClone(lb.faces[what.side])
          files.push(lb.faces[what.side].psd)
          title = `${lb.name} ${what.side}`
        } else if (db) {
          const d = p.discs?.find((x) => x.id === what.id)
          if (!d) throw new Error(`"${db.name}" isn't in this version: take the disc`)
          d.face = structuredClone(db.face)
          files.push(db.face.psd)
          title = `${db.name} label`
        } else if (kb) {
          const k = p.leaves.flatMap((l) => l.pockets ?? []).find((x) => x.id === what.id)
          if (!k) throw new Error(`Pocket "${kb.name}" isn't here: take its leaf`)
          k.face = structuredClone(kb.face)
          files.push(kb.face.psd)
          title = `pocket ${kb.name}`
        }
      } else if (what.kind === 'leaf') {
        const lb = pb.leaves.find((l) => l.id === what.id)
        if (!lb) {
          // removed there: remove it here too
          p.leaves = p.leaves.filter((l) => l.id !== what.id)
          title = 'leaf removal'
          return
        }
        const copy = structuredClone(lb)
        const i = p.leaves.findIndex((l) => l.id === what.id)
        if (i >= 0) p.leaves[i] = copy
        else {
          // where it sits there: after the same neighbour
          const j = pb.leaves.indexOf(lb)
          const prev = pb.leaves.slice(0, j).reverse().find((l) => p.leaves.some((x) => x.id === l.id))
          p.leaves.splice(prev ? p.leaves.findIndex((x) => x.id === prev.id) + 1 : 0, 0, copy)
        }
        if (!p.materials.some((m) => m.id === copy.materialId)) {
          const m = pb.materials.find((x) => x.id === copy.materialId)
          if (m) p.materials.push(structuredClone(m))
        }
        files.push(copy.faces.front.psd, copy.faces.back.psd, ...(copy.pockets ?? []).map((k) => k.face.psd))
        title = lb.name
      } else if (what.kind === 'disc') {
        const db = pb.discs?.find((x) => x.id === what.id)
        p.discs = (p.discs ?? []).filter((x) => x.id !== what.id)
        if (db) {
          p.discs.push(structuredClone(db))
          files.push(db.face.psd)
        }
        title = db?.name ?? 'disc removal'
      } else if (what.kind === 'material') {
        const mb = pb.materials.find((x) => x.id === what.id)
        if (!mb) return
        const i = p.materials.findIndex((x) => x.id === what.id)
        if (i >= 0) p.materials[i] = structuredClone(mb)
        else p.materials.push(structuredClone(mb))
        title = mb.name
      } else if (what.kind === 'binding') {
        p.binding = structuredClone(pb.binding)
        title = 'binding'
      } else if (what.kind === 'order') {
        const rank = new Map(pb.leaves.map((l, i) => [l.id, i]))
        const kept = p.leaves.filter((l) => rank.has(l.id)).sort((a, b) => rank.get(a.id)! - rank.get(b.id)!)
        const extra = p.leaves.filter((l) => !rank.has(l.id))
        p.leaves = [...kept, ...extra]
        title = 'page order'
      }
    })
    await takeFiles(from, files)
    await C.saveNow()
    for (const f of C.allFaces(S().project!)) if (f.face.psd && files.includes(f.face.psd)) void C.refreshFace(f.id, f.side)
    S().toast(`Took ${title} from "${from.label}"`)
    return title
  })
}
