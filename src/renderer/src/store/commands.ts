// User-level actions shared by menus, shortcuts and buttons.
import { DISC_PRINT, faceFileKind, newDisc, newFace, newLeaf, newPocket, PSD_RENDERER, SIZE_PRESETS, uid } from '@shared/defaults'
import type { Cutout, Disc, Face, FaceSide, FaceStatus, FoldDir, Guide, Leaf, Material, Pocket, PocketItem, Project, Pt, ShapeCut, Tab } from '@shared/types'
import {
  defaultPsdPath,
  discById,
  discLabel,
  discPsdPath,
  faceOf,
  faceFolds,
  faceCuts,
  faceHoles,
  faceKey,
  faceLabel,
  materialOf,
  sidecarPng,
  unfoldedWidth,
  allPockets,
  facePts,
  hasCustomOutline,
  leafOutline,
  leafShapes,
  pocketById,
  pocketLabel,
  pocketPsdPath,
  pocketInner,
  pocketRect,
  slug
} from '../model/geometry'
import { polyArea, roundPts, svgContours } from '../model/svg'
import type { ReadRequest, TemplateSpec } from '../psd/worker'
import PsdWorker from '../psd/worker?worker'
import { anchorsOf, layout2d, type Anchor, type Arrange } from '../model/layout2d'
import { api, S, type Layout2D } from './store'
import { MOD } from '../ui/keys'

// ---------------------------------------------------------------- worker client
const worker = new PsdWorker()
let reqId = 0
const pending = new Map<number, { res: (v: unknown) => void; rej: (e: Error) => void }>()
worker.onmessage = (e) => {
  const p = pending.get(e.data.id)
  if (!p) return
  pending.delete(e.data.id)
  if (e.data.ok) p.res(e.data.result)
  else p.rej(new Error(e.data.error))
}
function call<T>(type: string, payload: unknown, transfer: Transferable[] = []): Promise<T> {
  const id = ++reqId
  return new Promise<T>((res, rej) => {
    pending.set(id, { res: res as (v: unknown) => void, rej })
    worker.postMessage({ id, type, payload }, transfer)
  })
}

// ---------------------------------------------------------------- helpers
const P = () => S().project!
const leafById = (id: string) => P().leaves.find((l) => l.id === id)
/** Edit a face record of a leaf or a disc label. */
function editFace(id: string, side: FaceSide, fn: (f: Face) => void, mergeKey?: string) {
  edit((p) => {
    const f = faceOf(p, id, side)
    if (f) fn(f)
  }, mergeKey)
}
const faceName = (p: Project, id: string, side: FaceSide) => {
  const d = discById(p, id)
  if (d) return `${discLabel(p, id)} ${d.name}`
  const k = pocketById(p, id)
  return k ? `${pocketLabel(p, id)} ${k.pocket.name}` : faceLabel(p, id, side)
}
export const STATUSES: { id: FaceStatus; glyph: string; label: string }[] = [
  { id: 'idea', glyph: '○', label: 'Idea' },
  { id: 'sketch', glyph: '◔', label: 'Sketch' },
  { id: 'wip', glyph: '◑', label: 'In progress' },
  { id: 'final', glyph: '●', label: 'Final' },
  { id: 'approved', glyph: '✓', label: 'Approved' }
]

export function edit(fn: (p: Project) => void, mergeKey?: string) {
  S().update(fn, mergeKey)
}
export function editLeaf(id: string, fn: (l: Leaf, p: Project) => void, mergeKey?: string) {
  edit((p) => {
    const l = p.leaves.find((x) => x.id === id)
    if (l) fn(l, p)
  }, mergeKey)
}

// ---------------------------------------------------------------- leaves
export function addLeaf(afterId?: string | null, size?: { w: number; h: number }, materialId?: string) {
  const p = P()
  const ref = afterId ? leafById(afterId) : p.leaves[p.leaves.length - 1]
  const leaf = newLeaf(
    materialId ?? ref?.materialId ?? p.materials[0].id,
    `Leaf ${p.leaves.length + 1}`,
    size?.w ?? ref?.widthMm ?? SIZE_PRESETS[0].w,
    size?.h ?? ref?.heightMm ?? SIZE_PRESETS[0].h
  )
  edit((d) => {
    const i = afterId ? d.leaves.findIndex((l) => l.id === afterId) + 1 : d.leaves.length
    d.leaves.splice(i, 0, leaf)
  })
  S().select({ leafId: leaf.id, side: 'front' })
  return leaf.id
}
export function insertLeafBefore(id: string, size?: { w: number; h: number }, materialId?: string) {
  const p = P()
  const i = p.leaves.findIndex((l) => l.id === id)
  const ref = p.leaves[i]
  const leaf = newLeaf(materialId ?? ref.materialId, `Leaf ${p.leaves.length + 1}`, size?.w ?? ref.widthMm, size?.h ?? ref.heightMm)
  edit((d) => d.leaves.splice(i, 0, leaf))
  S().select({ leafId: leaf.id, side: 'front' })
  return leaf.id
}
export function duplicateLeaf(id: string) {
  const src = leafById(id)
  if (!src) return
  const copy: Leaf = structuredClone(src)
  copy.id = uid()
  copy.name = src.name + ' copy'
  if (copy.cutouts) copy.cutouts = copy.cutouts.map((c) => ({ ...c, id: uid() }))
  if (copy.shapes) copy.shapes = copy.shapes.map((c) => ({ ...c, id: uid() }))
  if (copy.tabs) copy.tabs = copy.tabs.map((c) => ({ ...c, id: uid() }))
  if (copy.pockets) copy.pockets = copy.pockets.map((k) => ({ ...k, id: uid(), face: { ...newFace(), status: k.face.status }, contents: k.contents.map((c) => ({ ...c, id: uid() })) }))
  copy.faces = { front: { ...newFace(), status: src.faces.front.status }, back: { ...newFace(), status: src.faces.back.status } }
  edit((d) => d.leaves.splice(d.leaves.findIndex((l) => l.id === id) + 1, 0, copy))
  S().select({ leafId: copy.id })
  return copy.id
}
export async function deleteLeaf(id: string) {
  const l = leafById(id)
  if (!l) return
  if (P().leaves.length <= 1) return S().toast('A booklet needs at least one leaf')
  const i = P().leaves.indexOf(l)
  edit((d) => {
    d.leaves = d.leaves.filter((x) => x.id !== id)
  })
  const next = P().leaves[Math.min(i, P().leaves.length - 1)]
  S().select({ leafId: next?.id ?? null })
  S().toast(`Deleted "${l.name}". PSD files are kept. ${MOD}+Z to undo`)
}
export function moveLeaf(id: string, toIndex: number) {
  edit((d) => {
    const i = d.leaves.findIndex((l) => l.id === id)
    if (i < 0) return
    const [l] = d.leaves.splice(i, 1)
    d.leaves.splice(Math.max(0, Math.min(d.leaves.length, toIndex)), 0, l)
  })
}
export const moveLeafBy = (id: string, delta: number) => moveLeaf(id, P().leaves.findIndex((l) => l.id === id) + delta)

export const setStatus = (id: string, side: FaceSide, s: FaceStatus) => editFace(id, side, (f) => void (f.status = s))
export function cycleStatus(id: string, side: FaceSide) {
  const f = faceOf(P(), id, side)
  if (!f) return
  const i = STATUSES.findIndex((s) => s.id === f.status)
  setStatus(id, side, STATUSES[(i + 1) % STATUSES.length].id)
}
export const setMaterial = (id: string, materialId: string) => editLeaf(id, (l) => void (l.materialId = materialId))
export const setSize = (id: string, w: number, h: number) =>
  editLeaf(id, (l) => {
    l.widthMm = w
    l.heightMm = h
  })
export const addPanel = (id: string, fold: FoldDir) =>
  editLeaf(id, (l) => {
    const prev = l.extraPanels.length ? l.extraPanels[l.extraPanels.length - 1].widthMm : l.widthMm
    l.extraPanels.push({ widthMm: Math.max(20, Math.round(prev - 4)), fold })
  })
export const removePanel = (id: string) => editLeaf(id, (l) => void l.extraPanels.pop())

// ---------------------------------------------------------------- discs
/** Add a disc. Without a holder it goes into the first leaf named like "…pocket…" that holds no disc yet. */
export function addDisc(name?: string, holder?: Partial<Disc['holder']>) {
  const p = P()
  const taken = new Set((p.discs ?? []).map((d) => d.holder.leafId))
  const pocket = p.leaves.find((l) => /pocket/i.test(l.name) && !taken.has(l.id))
  const leafId = holder?.leafId !== undefined ? holder.leafId : (pocket?.id ?? null)
  const leaf = p.leaves.find((l) => l.id === leafId)
  const d = newDisc(name ?? `Disc ${(p.discs?.length ?? 0) + 1}`, {
    leafId,
    side: holder?.side ?? 'back',
    xMm: holder?.xMm ?? (leaf ? Math.round(leaf.widthMm / 2 + 6) : 74),
    yMm: holder?.yMm ?? (leaf ? leaf.offsetYMm : 0)
  })
  edit((x) => void (x.discs = [...(x.discs ?? []), d]))
  S().select({ discId: d.id })
  return d.id
}
export const updateDisc = (id: string, fn: (d: Disc) => void, mergeKey?: string) =>
  edit((p) => {
    const d = discById(p, id)
    if (d) fn(d)
  }, mergeKey)
export function deleteDisc(id: string) {
  const d = discById(P(), id)
  if (!d) return
  edit((p) => void (p.discs = (p.discs ?? []).filter((x) => x.id !== id)))
  if (S().selection.discId === id) S().select({ discId: null })
  S().toast(`Deleted "${d.name}". Its PSD is kept. ${MOD}+Z to undo`)
}

// ---------------------------------------------------------------- pockets
/** A pocket that fits its leaf: by default a CD pocket (128 × 132) on the back, open at the fore edge, clear of the rings. */
export function addPocket(leafId: string, init: Partial<Pocket> = {}) {
  const p = P()
  const leaf = leafById(leafId)
  if (!leaf) return null
  const pvc = p.materials.find((m) => m.kind === 'plastic' && m.opacity < 0.5) ?? materialOf(p, leaf)
  const W = unfoldedWidth(leaf)
  const ring = leaf.punched ? p.binding.holeEdgeMm + p.binding.holeDiameterMm / 2 + 4 : 0
  // room for a 120 mm disc: glue on the three closed edges, plus 2 mm play
  const glue = init.glueMm ?? 5
  const across = init.open === 'top' || init.open === 'bottom'
  const w = init.widthMm ?? Math.min(122 + glue * (across ? 2 : 1), Math.max(20, leaf.widthMm - ring))
  const h = init.heightMm ?? Math.min(122 + glue * (across ? 1 : 2), leaf.heightMm)
  const k = newPocket(init.materialId ?? pvc.id, {
    name: `Pocket ${(leaf.pockets?.length ?? 0) + 1}`,
    widthMm: w,
    heightMm: h,
    xMm: Math.min(W, leaf.widthMm) - w / 2,
    yMm: leaf.offsetYMm + (leaf.heightMm - h) / 2,
    ...init
  })
  editLeaf(leafId, (l) => void (l.pockets = [...(l.pockets ?? []), k]))
  S().select({ leafId, side: k.side, pocketId: k.id })
  return k.id
}
export const updatePocket = (id: string, fn: (k: Pocket, l: Leaf) => void, mergeKey?: string) =>
  edit((p) => {
    for (const l of p.leaves) {
      const k = l.pockets?.find((x) => x.id === id)
      if (k) fn(k, l)
    }
  }, mergeKey)
export function deletePocket(id: string) {
  const f = pocketById(P(), id)
  if (!f) return
  edit((p) => {
    for (const l of p.leaves) if (l.pockets) l.pockets = l.pockets.filter((k) => k.id !== id)
  })
  if (S().selection.pocketId === id) S().select({ pocketId: null, leafId: f.leaf.id })
  S().toast(`Deleted "${f.pocket.name}". Its PSD is kept. ${MOD}+Z to undo`)
}
export function addPocketItem(pocketId: string, item: Partial<PocketItem> = {}) {
  const id = uid()
  updatePocket(pocketId, (k) => k.contents.push({ id, name: item.name ?? 'Insert', widthMm: item.widthMm ?? 120, heightMm: item.heightMm ?? 120, thicknessMm: item.thicknessMm ?? 0.3 }))
  return id
}
export const updatePocketItem = (pocketId: string, itemId: string, patch: Partial<Omit<PocketItem, 'id'>>, mergeKey?: string) =>
  updatePocket(pocketId, (k) => {
    const c = k.contents.find((x) => x.id === itemId)
    if (c) Object.assign(c, patch)
  }, mergeKey)
export const deletePocketItem = (pocketId: string, itemId: string) => updatePocket(pocketId, (k) => void (k.contents = k.contents.filter((c) => c.id !== itemId)))
/** Put a disc into a pocket: same leaf and side, centred in the space inside. */
export function discIntoPocket(discId: string, pocketId: string) {
  const f = pocketById(P(), pocketId)
  if (!f) return
  const { leaf, pocket: k } = f
  // centred in the space inside (the glue strips make it off-centre on the sheet)
  const r = pocketInner(leaf, k)
  const x = Math.round((r.x + r.w / 2) * 10) / 10
  const y = Math.round((r.y + r.h / 2 - leaf.heightMm / 2 + leaf.offsetYMm) * 10) / 10
  updateDisc(discId, (d) => {
    d.holder = { leafId: leaf.id, side: k.side, xMm: x, yMm: y }
  })
}

// ---------------------------------------------------------------- tabs
export function addTab(leafId: string, t: Partial<Tab> = {}) {
  const leaf = leafById(leafId)
  if (!leaf) return null
  const id = uid()
  const tab: Tab = { id, edge: 'fore', atMm: leaf.offsetYMm, lengthMm: 24, depthMm: 8, radiusMm: 2, ...t }
  editLeaf(leafId, (l) => void (l.tabs = [...(l.tabs ?? []), tab]))
  return id
}
export const updateTab = (id: string, patch: Partial<Omit<Tab, 'id'>>, mergeKey?: string) =>
  edit((p) => {
    for (const l of p.leaves) {
      const t = l.tabs?.find((x) => x.id === id)
      if (t) Object.assign(t, patch)
    }
  }, mergeKey)
export const deleteTab = (id: string) =>
  edit((p) => {
    for (const l of p.leaves) if (l.tabs) l.tabs = l.tabs.filter((t) => t.id !== id)
  })
/**
 * Index tabs down a run of leaves: one tab per leaf, stepping along the edge so each one shows.
 * Fore edge: from the top of the shortest leaf down; top / bottom: from the binding edge out.
 */
export function staggerTabs(leafIds: string[], edge: Tab['edge'], o: { lengthMm?: number; depthMm?: number; gapMm?: number; startMm?: number; labels?: string[]; replace?: boolean } = {}) {
  const p = P()
  const leaves = leafIds.map((id) => leafById(id)).filter(Boolean) as Leaf[]
  if (!leaves.length) return []
  const len = o.lengthMm ?? 22
  const gap = o.gapMm ?? 2
  const ring = p.binding.holeEdgeMm + p.binding.holeDiameterMm / 2 + 6
  // the run has to fit on every leaf's edge
  const top = Math.max(...leaves.map((l) => l.offsetYMm - l.heightMm / 2))
  const start = o.startMm ?? (edge === 'fore' ? top + 6 + len / 2 : ring + len / 2)
  const ids: string[] = []
  edit((d) => {
    leaves.forEach((src, i) => {
      const l = d.leaves.find((x) => x.id === src.id)!
      const id = uid()
      ids.push(id)
      const t: Tab = { id, edge, atMm: Math.round((start + i * (len + gap)) * 10) / 10, lengthMm: len, depthMm: o.depthMm ?? 8, radiusMm: 2, ...(o.labels?.[i] ? { label: o.labels[i] } : {}) }
      l.tabs = [...(o.replace ? (l.tabs ?? []).filter((x) => x.edge !== edge) : (l.tabs ?? [])), t]
    })
  })
  return ids
}

// ---------------------------------------------------------------- SVG die-cuts
/** Read an SVG: from a path (absolute or project-relative), from inline text, or from a file dialog. */
export async function readSvg(src?: { path?: string; text?: string }) {
  if (src?.text) return { name: 'inline.svg', text: src.text }
  const r = await api.dialog.readSvg(src?.path, S().dir ?? undefined)
  return r
}
/**
 * Die-cut window from an SVG: every closed shape becomes a contour, centred on the shape's bounding box.
 * Placed like a cut-out (x from the binding edge, y from the spine centre); default the leaf's base-panel centre.
 */
export async function addSvgShape(leafId: string, src?: { path?: string; text?: string }, o: { xMm?: number; yMm?: number; scale?: number; rotationDeg?: number; label?: string; widthMm?: number } = {}) {
  const leaf = leafById(leafId)
  if (!leaf) return null
  const r = await readSvg(src)
  if (!r) return null
  const sh = svgContours(r.text)
  const cx = sh.bbox.x + sh.bbox.w / 2
  const cy = sh.bbox.y + sh.bbox.h / 2
  const contours = sh.contours.map((c) => roundPts(c.map(([x, y]): Pt => [x - cx, y - cy])))
  const id = uid()
  const shape: ShapeCut = {
    id,
    label: o.label ?? r.name.replace(/\.svg$/i, ''),
    xMm: o.xMm ?? leaf.widthMm / 2,
    yMm: o.yMm ?? leaf.offsetYMm,
    rotationDeg: o.rotationDeg ?? 0,
    scale: o.scale ?? (o.widthMm ? o.widthMm / Math.max(0.01, sh.bbox.w) : 1),
    contours,
    source: r.name
  }
  editLeaf(leafId, (l) => void (l.shapes = [...(l.shapes ?? []), shape]))
  return { id, widthMm: sh.bbox.w * shape.scale, heightMm: sh.bbox.h * shape.scale, contours: contours.length }
}
export const updateShape = (id: string, patch: Partial<Omit<ShapeCut, 'id' | 'contours'>>, mergeKey?: string) =>
  edit((p) => {
    for (const l of p.leaves) {
      const x = l.shapes?.find((s) => s.id === id)
      if (x) Object.assign(x, patch)
    }
  }, mergeKey)
export const deleteShape = (id: string) =>
  edit((p) => {
    for (const l of p.leaves) if (l.shapes) l.shapes = l.shapes.filter((s) => s.id !== id)
  })
/**
 * The leaf's outline from an SVG (its largest closed shape). fit 'resize' sets the leaf to the shape's size
 * (the shape's top-left on the binding-edge top corner); 'stretch' scales the shape to the leaf as it is.
 */
export async function setSvgOutline(leafId: string, src?: { path?: string; text?: string }, fit: 'resize' | 'stretch' = 'resize') {
  const leaf = leafById(leafId)
  if (!leaf) return null
  const r = await readSvg(src)
  if (!r) return null
  const sh = svgContours(r.text)
  const main = [...sh.contours].sort((a, b) => Math.abs(polyArea(b)) - Math.abs(polyArea(a)))[0]
  const xs = main.map((p) => p[0])
  const ys = main.map((p) => p[1])
  const x0 = Math.min(...xs)
  const y0 = Math.min(...ys)
  const w = Math.max(...xs) - x0
  const h = Math.max(...ys) - y0
  const extra = leaf.extraPanels.reduce((a, b) => a + b.widthMm, 0)
  const W = fit === 'resize' ? w : unfoldedWidth(leaf)
  const H = fit === 'resize' ? h : leaf.heightMm
  const pts = roundPts(main.map(([x, y]): Pt => [((x - x0) * W) / w, ((y - y0) * H) / h]))
  editLeaf(leafId, (l) => {
    if (fit === 'resize') {
      l.widthMm = Math.max(10, Math.round((w - extra) * 10) / 10)
      l.heightMm = Math.round(h * 10) / 10
    }
    l.outline = { points: pts, source: r.name }
  })
  return { widthMm: W, heightMm: H, points: pts.length }
}
export const clearOutline = (leafId: string) => editLeaf(leafId, (l) => void (l.outline = null))

// ---------------------------------------------------------------- materials
export function addMaterial(base?: Material) {
  const p = P()
  const src = base ?? p.materials[0]
  const m: Material = { ...structuredClone(src), id: uid(), name: base ? `${src.name} copy` : 'New material' }
  edit((d) => d.materials.push(m))
  S().set('materialId', m.id)
  S().set('tab', 'material')
  return m.id
}
export function deleteMaterial(id: string) {
  const p = P()
  if (p.leaves.some((l) => l.materialId === id)) {
    S().toast('Material is in use. Reassign those leaves first', 'error')
    return false
  }
  if (p.materials.length <= 1) return false
  edit((d) => {
    d.materials = d.materials.filter((m) => m.id !== id)
  })
  S().set('materialId', P().materials[0].id)
  return true
}

// ---------------------------------------------------------------- 2D layout

/** Switch the 2D layout. Entering Free seeds positions for faces that have none from the arrangement on screen. */
export function setLayout2d(mode: Layout2D) {
  const s = S()
  localStorage.setItem('layout2d', mode)
  if (mode === 'free') {
    const p = P()
    const pos = p.board?.positions ?? {}
    const from = s.layout2d === 'free' ? 'spreads' : s.layout2d
    const seed = anchorsOf(layout2d(p, from, s.aspect2d, s.arrange2d), p)
    if (Object.keys(seed).some((k) => !pos[k]))
      edit((d) => {
        d.board = { positions: { ...seed, ...(d.board?.positions ?? {}) } }
      })
  }
  s.set('layout2d', mode)
}

export function setArrange(a: Arrange) {
  localStorage.setItem('arrange2d', a)
  S().set('arrange2d', a)
}

/** Replace free positions with an automatic arrangement (undoable). */
export function arrangeFree(from: 'spreads' | 'leaves', arrange: Arrange = S().arrange2d) {
  const p = P()
  const seed = anchorsOf(layout2d(p, from, S().aspect2d, arrange), p)
  edit((d) => {
    d.board = { positions: seed }
  })
  S().set('layout2d', 'free')
  localStorage.setItem('layout2d', 'free')
  S().set('frameRequest', S().frameRequest + 1)
}

export function setAnchor(key: string, a: Anchor, mergeKey?: string) {
  edit((d) => {
    d.board = { positions: { ...(d.board?.positions ?? {}), [key]: { x: Math.round(a.x * 10) / 10, y: Math.round(a.y * 10) / 10 } } }
  }, mergeKey)
}

// ---------------------------------------------------------------- cut-outs
const r1 = (v: number) => Math.round(v * 10) / 10
/** Drill the same circle (centre x from the binding edge, y from the spine centre) through each leaf. */
export function addCutout(leafIds: string[], xMm: number, yMm: number, diameters: number[], label?: string) {
  const ids: string[] = []
  edit((d) => {
    leafIds.forEach((lid, i) => {
      const l = d.leaves.find((x) => x.id === lid)
      if (!l) return
      const id = uid()
      ids.push(id)
      const dia = diameters[Math.min(i, diameters.length - 1)]
      l.cutouts = [...(l.cutouts ?? []), { id, xMm: r1(xMm), yMm: r1(yMm), diameterMm: r1(dia), ...(label ? { label } : {}) }]
    })
  })
  return ids
}
export function findCutout(id: string) {
  for (const l of P().leaves) {
    const c = l.cutouts?.find((x) => x.id === id)
    if (c) return { leaf: l, cut: c }
  }
  return null
}
export const updateCutout = (id: string, patch: Partial<Omit<Cutout, 'id'>>, mergeKey?: string) =>
  edit((d) => {
    for (const l of d.leaves) {
      const c = l.cutouts?.find((x) => x.id === id)
      if (c) Object.assign(c, patch)
    }
  }, mergeKey)
export const deleteCutouts = (ids: string[]) =>
  edit((d) => {
    for (const l of d.leaves) if (l.cutouts) l.cutouts = l.cutouts.filter((c) => !ids.includes(c.id))
  })

// ---------------------------------------------------------------- guides
export function addGuide(leafId: string, side: FaceSide, axis: Guide['axis'], mm: number) {
  const id = uid()
  editLeaf(leafId, (l) => {
    const f = l.faces[side]
    f.guides = [...(f.guides ?? []), { id, axis, mm: Math.round(mm * 10) / 10 }]
  })
  return id
}
export const moveGuide = (leafId: string, side: FaceSide, id: string, mm: number, mergeKey?: string) =>
  editLeaf(leafId, (l) => {
    const g = l.faces[side].guides?.find((x) => x.id === id)
    if (g) g.mm = Math.round(mm * 10) / 10
  }, mergeKey)
export const deleteGuide = (leafId: string, side: FaceSide, id: string) =>
  editLeaf(leafId, (l) => {
    l.faces[side].guides = (l.faces[side].guides ?? []).filter((g) => g.id !== id)
  })
export const clearGuides = (leafId: string, side: FaceSide) => editLeaf(leafId, (l) => void (l.faces[side].guides = []))
export function clearAllGuides() {
  edit((d) => {
    for (const l of d.leaves) for (const side of ['front', 'back'] as const) l.faces[side].guides = []
  })
}
/** Copy one guide to the other side of the leaf, mirrored so it lands on the same physical spot. */
export function mirrorGuide(leafId: string, side: FaceSide, id: string) {
  editLeaf(leafId, (l) => {
    const g = l.faces[side].guides?.find((x) => x.id === id)
    if (!g) return
    const other = side === 'front' ? 'back' : 'front'
    const mm = g.axis === 'v' ? unfoldedWidth(l) - g.mm : g.mm
    l.faces[other].guides = [...(l.faces[other].guides ?? []), { id: uid(), axis: g.axis, mm }]
  })
}
/** Copy a guide to the same side of every leaf (by distance from the binding edge for vertical guides). */
export function guideToAll(leafId: string, side: FaceSide, id: string) {
  edit((d) => {
    const src = d.leaves.find((l) => l.id === leafId)
    const g = src?.faces[side].guides?.find((x) => x.id === id)
    if (!src || !g) return
    const fromBinding = g.axis === 'v' ? (side === 'front' ? g.mm : unfoldedWidth(src) - g.mm) : g.mm
    for (const l of d.leaves) {
      if (l.id === leafId) continue
      const mm = g.axis === 'v' ? (side === 'front' ? fromBinding : unfoldedWidth(l) - fromBinding) : g.mm
      l.faces[side].guides = [...(l.faces[side].guides ?? []), { id: uid(), axis: g.axis, mm }]
    }
  })
}

// ---------------------------------------------------------------- notes
/** Pin a note. With text (scripts / MCP) it is stored directly; without, the note editor opens. */
export function addNote(leafId: string, side: FaceSide, x: number, y: number, text?: string, author?: string) {
  const id = uid()
  editLeaf(leafId, (l) =>
    l.faces[side].notes.push({ id, x, y, text: text ?? '', author: author ?? S().settings.author, createdAt: Date.now(), resolved: false })
  )
  S().select({ leafId, side })
  if (text === undefined) useNote(id)
  return id
}
function useNote(id: string) {
  S().set('editingNote', id)
}
export const updateNote = (leafId: string, side: FaceSide, id: string, patch: Partial<{ text: string; resolved: boolean; x: number; y: number }>, merge?: string) =>
  editLeaf(leafId, (l) => {
    const n = l.faces[side].notes.find((x) => x.id === id)
    if (n) Object.assign(n, patch)
  }, merge)
export const deleteNote = (leafId: string, side: FaceSide, id: string) =>
  editLeaf(leafId, (l) => {
    l.faces[side].notes = l.faces[side].notes.filter((n) => n.id !== id)
  })

// ---------------------------------------------------------------- PSD round trip
function templateSpec(p: Project, leaf: Leaf, side: FaceSide, dpiOverride?: number): TemplateSpec {
  const m = materialOf(p, leaf)
  const dpi = dpiOverride ?? m.print.dpi
  const k = dpi / 25.4
  const b = m.print.bleedMm
  const W = unfoldedWidth(leaf)
  const px = (mm: number) => Math.round(mm * k)
  const holes = faceHoles(leaf, side, p.binding).filter((h) => !h.outside)
  const bandW = p.binding.holeEdgeMm + p.binding.holeDiameterMm / 2 + 3
  const ringBand: [number, number] | null = leaf.punched
    ? side === 'front'
      ? [px(b), px(b + bandW)]
      : [px(b + W - bandW), px(b + W)]
    : null
  return {
    wPx: px(W + 2 * b),
    hPx: px(leaf.heightMm + 2 * b),
    dpi,
    pxPerMm: k,
    bleedPx: px(b),
    safePx: px(m.print.safeMm),
    paper: m.color,
    label: `${faceLabel(p, leaf.id, side)} ${leaf.name} · ${side} · ${m.name}`,
    folds: faceFolds(leaf, side).map((f) => ({ xPx: px(b + f.x), kind: f.kind })),
    guides: (leaf.faces[side].guides ?? []).map((g) => ({ axis: g.axis, px: px(b + g.mm) })),
    holes: holes.map((h) => ({ xPx: px(b + h.x), yPx: px(b + h.y), rPx: k * h.r })),
    cuts: faceCuts(leaf, side)
      .filter((h) => !h.outside)
      .map((h) => ({ xPx: px(b + h.x), yPx: px(b + h.y), rPx: k * h.r })),
    outline: hasCustomOutline(leaf) ? facePts(leaf, side, leafOutline(leaf)).map(([x, y]): Pt => [k * (b + x), k * (b + y)]) : undefined,
    shapes: leafShapes(leaf).flatMap((sh) => sh.contours.map((c) => facePts(leaf, side, c).map(([x, y]): Pt => [k * (b + x), k * (b + y)]))),
    pockets: (leaf.pockets ?? [])
      .filter((pk) => pk.side === side)
      .map((pk) => {
        const r = pocketRect(leaf, pk)
        const x = side === 'front' ? r.x : W - r.x - r.w
        // binding / fore are left / right as you look at this face
        const lr = (e: 'fore' | 'binding') => ((e === 'fore') === (side === 'front') ? 'right' : 'left')
        const open = pk.open === 'top' || pk.open === 'bottom' ? pk.open : lr(pk.open)
        return { x: px(b + x), y: px(b + r.y), w: px(r.w), h: px(r.h), glue: px(pk.glueMm), open, label: `${pocketLabel(p, pk.id)} ${pk.name}` }
      }),
    ringBand
  }
}

/** The pocket sheet's outer face, in the holder face's orientation. */
function pocketTemplateSpec(p: Project, leaf: Leaf, pk: Pocket, dpiOverride?: number): TemplateSpec {
  const m = p.materials.find((x) => x.id === pk.materialId) ?? materialOf(p, leaf)
  const dpi = dpiOverride ?? m.print.dpi
  const k = dpi / 25.4
  const b = m.print.bleedMm
  const px = (mm: number) => Math.round(mm * k)
  const lr = (e: 'fore' | 'binding') => ((e === 'fore') === (pk.side === 'front') ? 'right' : 'left')
  const open = pk.open === 'top' || pk.open === 'bottom' ? pk.open : lr(pk.open)
  const g = px(pk.glueMm)
  const W = px(pk.widthMm)
  const H = px(pk.heightMm)
  return {
    wPx: px(pk.widthMm + 2 * b),
    hPx: px(pk.heightMm + 2 * b),
    dpi,
    pxPerMm: k,
    bleedPx: px(b),
    safePx: px(m.print.safeMm),
    paper: m.color,
    label: `${pocketLabel(p, pk.id)} ${pk.name} · on ${leaf.name} ${pk.side} · ${m.name} · open ${open}`,
    folds: [],
    holes: [],
    // the glue strips show as a pocket outline the size of the sheet
    pockets: [{ x: px(b), y: px(b), w: W, h: H, glue: g, open, label: 'glue' }],
    ringBand: null
  }
}

function discTemplateSpec(p: Project, d: Disc, dpiOverride?: number): TemplateSpec {
  const pr = DISC_PRINT
  const dpi = dpiOverride ?? pr.dpi
  const k = dpi / 25.4
  const b = pr.bleedMm
  const px = (mm: number) => Math.round(mm * k)
  const c = px(b + d.diameterMm / 2)
  return {
    wPx: px(d.diameterMm + 2 * b),
    hPx: px(d.diameterMm + 2 * b),
    dpi,
    pxPerMm: k,
    bleedPx: px(b),
    safePx: px(pr.safeMm),
    paper: d.whiteBase ? '#ffffff' : '#c9cdd2',
    label: `${discLabel(p, d.id)} ${d.name} · label · Ø${d.diameterMm} · print ${d.printInnerMm}–${d.printOuterMm}mm`,
    folds: [],
    holes: [],
    ringBand: null,
    disc: { cx: c, cy: c, rOuter: (k * d.diameterMm) / 2, rPrintOuter: (k * d.printOuterMm) / 2, rPrintInner: (k * d.printInnerMm) / 2, rHub: (k * d.hubMm) / 2, rHole: (k * d.holeMm) / 2 }
  }
}

export async function createPsd(leafId: string, side: FaceSide, overwrite = false): Promise<string | null> {
  const { dir } = S()
  const leaf = leafById(leafId)
  const disc = discById(P(), leafId)
  const pk = pocketById(P(), leafId)
  if (!dir || (!leaf && !disc && !pk)) return null
  const face = faceOf(P(), leafId, disc || pk ? 'front' : side)!
  // vector files and layout documents have templates of their own
  const kind = face.psd ? faceFileKind(face.psd) : 'psd'
  if (kind === 'vector') return createVectorFace(leafId, side, overwrite)
  if (kind === 'layout') {
    if (overwrite) {
      S().toast(`${faceName(P(), leafId, side)} is page ${(face.page ?? 0) + 1} of ${face.psd}: make a fresh one with Lay Out in DesignCraft`, 'error')
      return null
    }
    const [lst] = await api.fs.stat(dir, [face.psd!])
    if (!lst.exists) throw new Error(`${face.psd} not found`)
    return face.psd
  }
  const rel = face.psd ?? (disc ? discPsdPath(disc) : pk ? pocketPsdPath(pk.leaf, pk.pocket) : defaultPsdPath(leaf!, side))
  const [st] = await api.fs.stat(dir, [rel])
  if (st.exists && !overwrite) {
    if (!face.psd) editFace(leafId, side, (f) => void (f.psd = rel))
    return rel
  }
  if (st.exists && overwrite) {
    const ok = await api.dialog.confirm('Replace the PSD with a fresh template?', `${rel}\nAll artwork in it will be lost.`, 'Replace')
    if (!ok) return null
  }
  const spec = disc ? discTemplateSpec(P(), disc) : pk ? pocketTemplateSpec(P(), pk.leaf, pk.pocket) : templateSpec(P(), leaf!, side)
  const buf = await call<ArrayBuffer>('template', spec)
  await api.fs.write(dir, rel, buf)
  editFace(leafId, side, (f) => void (f.psd = rel))
  S().toast(`Created ${rel}`)
  return rel
}

export async function openFace(leafId: string, side: FaceSide) {
  const { dir } = S()
  if (!dir) return
  const rel = await createPsd(leafId, side)
  if (!rel) return
  const err = await api.editor.open(dir, rel)
  if (err) S().toast(`Could not open editor: ${err}`, 'error')
  else S().set('hint', `Opened ${rel}. Save in your editor and the preview updates.`)
}

export async function revealFace(leafId: string, side: FaceSide) {
  const { dir } = S()
  const face = faceOf(P(), leafId, side)
  if (!dir || !face) return
  await api.editor.reveal(dir, face.psd ?? 'faces')
}

// ---------------------------------------------------------------- VectorCraft / DesignCraft
// A face file may be a vector file (one artboard per face, edited in VectorCraft or Illustrator) or a page of a
// layout document (DesignCraft / InDesign IDML: one document for the whole booklet, a page per face).

/** Trim size and bleed of a face, mm. */
export function faceBox(p: Project, id: string, side: FaceSide): { wMm: number; hMm: number; bleedMm: number } | null {
  const leaf = p.leaves.find((l) => l.id === id)
  if (leaf) return { wMm: unfoldedWidth(leaf), hMm: leaf.heightMm, bleedMm: materialOf(p, leaf).print.bleedMm }
  const d = discById(p, id)
  if (d) return { wMm: d.diameterMm, hMm: d.diameterMm, bleedMm: DISC_PRINT.bleedMm }
  const pk = pocketById(p, id)
  if (pk) {
    const m = p.materials.find((x) => x.id === pk.pocket.materialId) ?? materialOf(p, pk.leaf)
    return { wMm: pk.pocket.widthMm, hMm: pk.pocket.heightMm, bleedMm: m.print.bleedMm }
  }
  void side
  return null
}

function specOf(p: Project, id: string, side: FaceSide, dpi?: number): TemplateSpec | null {
  const leaf = p.leaves.find((l) => l.id === id)
  if (leaf) return templateSpec(p, leaf, side, dpi)
  const d = discById(p, id)
  if (d) return discTemplateSpec(p, d, dpi)
  const pk = pocketById(p, id)
  return pk ? pocketTemplateSpec(p, pk.leaf, pk.pocket, dpi) : null
}

/** The face order of a layout document: leaves front then back in reading order, then pockets, then disc labels. */
export function layoutFaces(p: Project): { id: string; side: FaceSide; face: Face; label: string }[] {
  return [
    ...p.leaves.flatMap((l) => (['front', 'back'] as FaceSide[]).map((side) => ({ id: l.id, side, face: l.faces[side], label: faceName(p, l.id, side) }))),
    ...allPockets(p).map(({ pocket }) => ({ id: pocket.id, side: 'front' as FaceSide, face: pocket.face, label: faceName(p, pocket.id, 'front') })),
    ...(p.discs ?? []).map((d) => ({ id: d.id, side: 'front' as FaceSide, face: d.face, label: faceName(p, d.id, 'front') }))
  ]
}

const GUIDES_DPI = 150
const b64 = (buf: ArrayBuffer) => {
  const u = new Uint8Array(buf)
  let s = ''
  for (let i = 0; i < u.length; i += 0x8000) s += String.fromCharCode(...u.subarray(i, i + 0x8000))
  return btoa(s)
}
const esc = (s: string) => s.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]!)

/** A face template as SVG in mm (bleed box): paper and guides on _ layers (left out of the preview), an empty Artwork layer. */
async function vectorTemplateSvg(p: Project, id: string, side: FaceSide): Promise<string> {
  const box = faceBox(p, id, side)!
  const spec = specOf(p, id, side, GUIDES_DPI)!
  const guides = await call<ArrayBuffer>('guides', spec)
  const W = +(box.wMm + 2 * box.bleedMm).toFixed(3)
  const H = +(box.hMm + 2 * box.bleedMm).toFixed(3)
  const L = (name: string, body: string, locked = true) =>
    `<g id="${esc(name.replace(/\W+/g, '-'))}" inkscape:groupmode="layer" inkscape:label="${esc(name)}"${locked ? ' sodipodi:insensitive="true"' : ''}>${body}</g>`
  return [
    `<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" xmlns:inkscape="http://www.inkscape.org/namespaces/inkscape" xmlns:sodipodi="http://sodipodi.sourceforge.net/DTD/sodipodi-0.dtd" width="${W}mm" height="${H}mm" viewBox="0 0 ${W} ${H}">`,
    `<title>${esc(spec.label)}</title>`,
    L('_PAPER', `<rect x="0" y="0" width="${W}" height="${H}" fill="${esc(spec.paper)}"/>`),
    L('Artwork', '', false),
    L('_GUIDES (hidden from preview)', `<image x="0" y="0" width="${W}" height="${H}" preserveAspectRatio="none" href="data:image/png;base64,${b64(guides)}" xlink:href="data:image/png;base64,${b64(guides)}"/>`),
    '</svg>'
  ].join('\n')
}

const pathWithExt = (rel: string, ext: string) => rel.replace(/\.[^./]+$/, ext)
function defaultArtPath(p: Project, id: string, side: FaceSide, ext: string): string {
  const leaf = p.leaves.find((l) => l.id === id)
  const d = discById(p, id)
  const pk = pocketById(p, id)
  return pathWithExt(leaf ? defaultPsdPath(leaf, side) : d ? discPsdPath(d) : pocketPsdPath(pk!.leaf, pk!.pocket), ext)
}

/** Give a face a new VectorCraft file at its exact size (bleed box, guides on a locked _GUIDES layer). */
export async function createVectorFace(id: string, side: FaceSide, overwrite = false): Promise<string | null> {
  const { dir } = S()
  const face = faceOf(P(), id, side)
  if (!dir || !face) return null
  const cur = face.psd
  if (cur && faceFileKind(cur) === 'vector' && !overwrite) {
    const [st] = await api.fs.stat(dir, [cur])
    if (st.exists) return cur
  }
  let rel = cur && faceFileKind(cur) === 'vector' && /\.(vectorcraft|drawcraft)$/i.test(cur) ? cur : defaultArtPath(P(), id, side, '.vectorcraft')
  const [st] = await api.fs.stat(dir, [rel, ...(cur ? [cur] : [])])
  if (st.exists) {
    if (!(await api.dialog.confirm('Replace the VectorCraft file with a fresh template?', `${rel}\nAll artwork in it will be lost.`, 'Replace'))) return null
  } else if (cur && faceFileKind(cur) !== 'vector') {
    if (!(await api.dialog.confirm(`Use a new VectorCraft file for ${faceName(P(), id, side)}?`, `It uses ${cur}${face.page ? ` (page ${face.page + 1})` : ''} now. That file is kept.`, 'Use VectorCraft'))) return null
  }
  await api.craft.createVector(dir, rel, await vectorTemplateSvg(P(), id, side))
  editFace(id, side, (f) => {
    f.psd = rel
    delete f.page
  })
  S().toast(`Created ${rel}`)
  void refreshFace(id, side)
  return rel
}

export async function openFaceInVectorCraft(id: string, side: FaceSide) {
  const { dir } = S()
  if (!dir) return
  const rel = await createVectorFace(id, side)
  if (!rel) return
  const err = await api.editor.open(dir, rel)
  if (err) S().toast(`Could not open VectorCraft: ${err}`, 'error')
  else S().set('hint', `Opened ${rel} in VectorCraft. Save there and the preview updates.`)
}

/**
 * One DesignCraft document for the whole booklet: a page per face (layoutFaces order) at its own size, the face guides
 * on a locked non-printing layer, fold lines as ruler guides, each face's art placed on its page. It is the final-draft view:
 * faces keep their own PSD / vector file (and faces without one stay that way, to get a PSD), so Photocraft and
 * VectorCraft stay the editors. The project remembers it as layoutDoc.
 */
export async function createLayoutDoc(opts: { overwrite?: boolean; path?: string } = {}): Promise<{ path: string; pages: number; artPlaced: number } | null> {
  const { dir } = S()
  if (!dir) return null
  const p = P()
  const faces = layoutFaces(p)
  if (!faces.length) throw new Error('The booklet has no faces')
  let rel = opts.path ?? `faces/${slug(p.name) || 'booklet'}-layout.designcraft`
  if (!/\.designcraft$/i.test(rel)) rel += '.designcraft'
  const [st] = await api.fs.stat(dir, [rel])
  if (st.exists && !opts.overwrite) {
    if (!(await api.dialog.confirm('Replace the layout document?', `${rel}\nAll artwork in it will be lost. Faces linked to it get fresh pages.`, 'Replace'))) return null
  }
  S().toast(`Building ${faces.length} DesignCraft pages…`)
  const pages = await Promise.all(
    faces.map(async ({ id, side }) => {
      const box = faceBox(p, id, side)!
      const leaf = p.leaves.find((l) => l.id === id)
      const guides = await call<ArrayBuffer>('guides', specOf(p, id, side, GUIDES_DPI)!)
      return { wMm: box.wMm, hMm: box.hMm, guides, folds: leaf ? faceFolds(leaf, side).map((f) => f.x) : [] }
    })
  )
  const bleed = Math.max(...faces.map((f) => faceBox(p, f.id, f.side)!.bleedMm))
  const safe = Math.min(...p.leaves.map((l) => materialOf(p, l).print.safeMm), 5)
  await api.craft.createLayout(dir, rel, pages, bleed, safe, p.name)
  // the art faces have now (PSDs, placeable vector files) goes onto their pages, so the document shows the whole booklet
  const art = artItems(p, faces, 0, rel)
  const pl = art.length ? await api.craft.placeArt(dir, rel, art) : { placed: 0 }
  edit((x) => {
    x.layoutDoc = rel
    // faces that showed a replaced document's pages get fresh pages of the new one
    layoutFaces(x).forEach(({ face }, i) => face.psd === rel && (face.page = i))
  })
  S().toast(`Created ${rel}: ${faces.length} pages, ${pl.placed} with face art placed`)
  await reloadAllPreviews()
  return { path: rel, pages: faces.length, artPlaced: pl.placed }
}

/** The booklet's layout document: the one it made (layoutDoc), else one faces show (link_layout, older booklets). */
export function layoutDocOf(p: Project): string | undefined {
  return p.layoutDoc ?? layoutFaces(p).find((f) => f.face.psd && faceFileKind(f.face.psd) === 'layout')?.face.psd ?? undefined
}

/**
 * Faces that show a page of the layout document go back to no art file (Create PSD & Open), so Photocraft / VectorCraft
 * edit them; the document stays the booklet's final-draft view (layoutDoc). Returns the faces unlinked.
 */
export async function unlinkLayoutDoc(docRel?: string): Promise<{ path: string; unlinked: string[] } | null> {
  const p = P()
  const rel = docRel ?? layoutDocOf(p)
  if (!rel) throw new Error('The booklet has no layout document')
  const unlinked = layoutFaces(p).filter((f) => f.face.psd === rel).map((f) => f.label)
  edit((x) => {
    x.layoutDoc = rel
    for (const { face } of layoutFaces(x))
      if (face.psd === rel) {
        face.psd = null
        delete face.page
      }
  })
  S().toast(unlinked.length ? `${unlinked.length} face${unlinked.length === 1 ? '' : 's'} no longer use ${rel}` : `No face uses ${rel}`)
  await reloadAllPreviews()
  return { path: rel, unlinked }
}

/** Art DesignCraft can place: PSDs and vector files other than VectorCraft's own. */
const PLACEABLE = /\.(psd|psb|ai|pdf|svg|eps)$/i

/** Face art for a layout document: faces[i] is on page i - offset; faces that use the document itself are left out. */
function artItems(p: Project, faces: ReturnType<typeof layoutFaces>, offset: number, docRel: string) {
  return faces.flatMap(({ id, side, face }, i) =>
    face.psd && face.psd !== docRel && PLACEABLE.test(face.psd) && i - offset >= 0 ? [{ page: i - offset, rel: face.psd, bleedMm: faceBox(p, id, side)!.bleedMm }] : []
  )
}

/**
 * Put the art of faces that use their own file (PSD, .ai, .pdf, .svg) onto their pages of the booklet's layout document,
 * linked, on a locked layer under the others. Pages are matched as the document is linked (face i on page i by default).
 */
export async function placeArtInLayout(docRel?: string, ask = false, quiet = false) {
  const { dir } = S()
  if (!dir) return null
  const p = P()
  const faces = layoutFaces(p)
  const rel = docRel ?? layoutDocOf(p)
  if (!rel) throw new Error('The booklet has no layout document yet: use Lay Out Booklet in DesignCraft')
  // offset from the faces already linked to it (link_layout may start at a later face); the most common one wins
  const counts = new Map<number, number>()
  faces.forEach((f, i) => f.face.psd === rel && counts.set(i - (f.face.page ?? 0), (counts.get(i - (f.face.page ?? 0)) ?? 0) + 1))
  const offset = [...counts].sort((a, b) => b[1] - a[1])[0]?.[0] ?? 0
  const items = artItems(p, faces, offset, rel)
  if (!items.length) {
    if (!quiet) S().toast('No PSD or vector art to place: every face uses the layout document or has no file')
    return { placed: 0, skipped: 0, warnings: [] }
  }
  if (ask && !(await api.dialog.confirm(`Place the art of ${items.length} faces in ${rel}?`, 'Each face\'s PSD (or .ai / .pdf / .svg) is placed, linked, on its page, on a locked layer under your own. The document is saved: save and close it in DesignCraft first.', 'Place art'))) return null
  const r = await api.craft.placeArt(dir, rel, items)
  if (!quiet || r.placed) S().toast(`${rel}: placed ${r.placed} face file${r.placed === 1 ? '' : 's'}${r.skipped ? `, ${r.skipped} already there` : ''}`)
  for (const w of r.warnings) S().toast(w, 'error')
  return { path: rel, ...r }
}

export async function openLayoutInDesignCraft() {
  const { dir } = S()
  if (!dir) return
  let existing = layoutDocOf(P())
  if (existing && !(await api.fs.stat(dir, [existing]))[0].exists) existing = undefined
  const rel = existing ?? (await createLayoutDoc())?.path
  if (!rel) return
  // an existing document (made before art placement, or faces given PSDs since) gets the art it lacks; placed art is skipped
  if (existing) {
    try {
      await placeArtInLayout(rel, false, true)
    } catch (e) {
      S().toast(`Could not place face art in ${rel}: ${(e as Error).message}`, 'error')
    }
  }
  const err = await api.editor.open(dir, rel)
  if (err) S().toast(`Could not open DesignCraft: ${err}`, 'error')
  else S().set('hint', `Opened ${rel} in DesignCraft: each face's art is placed there, linked. Edit faces in Photocraft / VectorCraft; their saves show up in it.`)
}

/**
 * Use an existing DesignCraft / InDesign (IDML, INDD) document for the booklet: page i becomes face i (layoutFaces order),
 * starting at face `from`. Returns the pages that don't match their face's size.
 */
export async function linkLayoutDoc(src?: string, opts: { from?: number; onlyEmpty?: boolean } = {}) {
  const { dir } = S()
  if (!dir) return null
  const got = await api.craft.importFile(dir, src, 'layout')
  if (!got) return null
  const { pages } = await api.craft.render(dir, got.rel, 0)
  const faces = layoutFaces(P())
  const from = Math.max(0, opts.from ?? 0)
  const n = Math.min(pages.length, faces.length - from)
  const mismatches: string[] = []
  edit((x) => {
    const fs = layoutFaces(x)
    for (let i = 0; i < n; i++) {
      const f = fs[from + i]
      if (opts.onlyEmpty && f.face.psd) continue
      f.face.psd = got.rel
      f.face.page = i
      const box = faceBox(x, f.id, f.side)!
      const pg = pages[i]
      if (Math.abs(pg.wMm - box.wMm) > 0.5 || Math.abs(pg.hMm - box.hMm) > 0.5)
        mismatches.push(`page ${i + 1} is ${pg.wMm}×${pg.hMm} mm, ${f.label} is ${Math.round(box.wMm * 10) / 10}×${Math.round(box.hMm * 10) / 10} mm`)
    }
  })
  const extra = pages.length - n
  const notes = [...got.warnings, ...(extra > 0 ? [`${extra} page${extra > 1 ? 's' : ''} past the last face not used`] : []), ...mismatches]
  S().toast(`${got.rel}: ${n} page${n === 1 ? '' : 's'} linked to faces${mismatches.length ? `, ${mismatches.length} of a different size` : ''}`, mismatches.length ? 'error' : undefined)
  await reloadAllPreviews()
  return { path: got.rel, pages: pages.length, linked: n, notes }
}

/** Use any art file for one face (PSD, vector file or a layout document page); a dialog when src is empty. */
export async function linkFaceFile(id: string, side: FaceSide, src?: string, page?: number) {
  const { dir } = S()
  if (!dir || !faceOf(P(), id, side)) return null
  const got = await api.craft.importFile(dir, src, 'any')
  if (!got) return null
  editFace(id, side, (f) => {
    f.psd = got.rel
    if (page && faceFileKind(got.rel) !== 'psd') f.page = page
    else delete f.page
  })
  await refreshFace(id, side)
  for (const w of got.warnings) S().toast(w)
  return { path: got.rel, page: faceOf(P(), id, side)?.page ?? 0 }
}

/** Which artboard (vector file) or page (layout document) a face shows, 0-based. */
export async function setFacePage(id: string, side: FaceSide, page: number) {
  editFace(id, side, (f) => {
    if (page > 0) f.page = Math.round(page)
    else delete f.page
  })
  await refreshFace(id, side)
}

/** Project-relative files placed on the layout page each face shows (from its last render). */
const pageLinks = new Map<string, string[]>()

const inflight = new Map<string, Promise<void>>()
export function refreshFace(leafId: string, side: FaceSide): Promise<void> {
  const key = faceKey(leafId, side)
  const run = async () => {
    const { dir } = S()
    const face = faceOf(P(), leafId, side)
    const rel = face?.psd
    if (!dir || !face || !rel) return
    S().setRuntime(key, { busy: true, error: undefined })
    try {
      const kind = faceFileKind(rel)
      if (kind === 'vector' || kind === 'layout') {
        const [st] = await api.fs.stat(dir, [rel])
        if (!st.exists) throw new Error(`${rel} not found`)
        // VectorCraft converts the artboard to a layered PSD; DesignCraft renders the page with the document bleed
        const cr = await api.craft.render(dir, rel, face.page ?? 0)
        const box = faceBox(P(), leafId, side)
        const req: ReadRequest = {
          psd: kind === 'vector' ? cr.data : null,
          png: kind === 'layout' ? cr.data : null,
          pngNewer: false,
          source: kind === 'vector' && face.source !== 'png' ? face.source : 'layers',
          fileMtime: st.mtime,
          maxPx: 2400,
          fit: box ? { ...box, srcBleedMm: cr.bleedMm } : undefined,
          format: kind,
          page: cr.page,
          pages: cr.pages.length,
          warnings: cr.warnings
        }
        pageLinks.set(key, (cr.links ?? []).map((l) => (l.startsWith(dir + '/') ? l.slice(dir.length + 1) : l)))
        const res = await call<{ png: ArrayBuffer; masks: Record<string, ArrayBuffer>; info: import('@shared/types').PsdInfo }>('read', req, [cr.data])
        await api.preview.write(dir, key, res.png, res.info, res.masks)
        S().setRuntime(key, { busy: false, rev: (S().runtime[key]?.rev ?? 0) + 1, info: res.info })
        return
      }
      const png = sidecarPng(rel)
      const [ps, pn] = await api.fs.stat(dir, [rel, png])
      if (!ps.exists) throw new Error(`${rel} not found`)
      const req: ReadRequest = {
        psd: await api.fs.read(dir, rel),
        png: pn.exists ? await api.fs.read(dir, png) : null,
        pngNewer: pn.exists && pn.mtime >= ps.mtime - 1000,
        source: face.source,
        fileMtime: ps.mtime,
        maxPx: 2400
      }
      const transfer = [req.psd!, ...(req.png ? [req.png] : [])]
      const res = await call<{ png: ArrayBuffer; masks: Record<string, ArrayBuffer>; info: import('@shared/types').PsdInfo }>('read', req, transfer)
      await api.preview.write(dir, key, res.png, res.info, res.masks)
      const prev = S().runtime[key]?.rev ?? 0
      S().setRuntime(key, { busy: false, rev: prev + 1, info: res.info })
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err)
      S().setRuntime(key, { busy: false, error: msg })
      S().toast(`${faceName(P(), leafId, side)}: ${msg}`, 'error')
    }
  }
  // serialise per face; if one is running, chain one more after it
  const prev = inflight.get(key) ?? Promise.resolve()
  const next = prev.then(run, run).finally(() => {
    if (inflight.get(key) === next) inflight.delete(key)
  })
  inflight.set(key, next)
  return next
}

/** Render any PSD (e.g. one from the version history) to a preview PNG. */
export async function renderPsd(psd: ArrayBuffer, source: import('@shared/types').FaceSource = 'auto', maxPx = 1200): Promise<ArrayBuffer> {
  const req: ReadRequest = { psd, png: null, pngNewer: false, source, fileMtime: 0, maxPx }
  const res = await call<{ png: ArrayBuffer }>('read', req, [psd])
  return res.png
}

/** An editor saved a face file outside the booklet (e.g. PhotoCraft's Save As into ~/Desktop): offer to move it in,
 * so the preview updates and a live session sees the save. */
let adoptAsking = false
export async function offerAdopt(abs: string, rel: string) {
  const { dir, project } = S()
  if (!dir || !project || adoptAsking) return
  if (!allFaces(project).some((f) => f.face.psd === rel)) return
  adoptAsking = true
  try {
    const ok = await api.dialog.confirm(
      `${rel.slice(6)} was saved outside the booklet`,
      `It went to ${abs}, so the booklet (and anyone in a live session) can't see it.\n\nMove it into the booklet's faces folder? The copy there now is kept in .booklet/replaced/.`,
      'Move it in'
    )
    if (!ok) return
    await api.fs.adoptFace(dir, abs, rel)
    S().toast(`Moved ${rel.slice(6)} into the booklet`)
  } catch (e) {
    S().toast(e instanceof Error ? e.message : String(e), 'error')
  } finally {
    adoptAsking = false
  }
}

/** Called by the file watcher with a project-relative path. */
export function onFaceFileChanged(rel: string) {
  const p = S().project
  if (!p) return
  for (const { id, side, face } of allFaces(p)) {
    const psd = face.psd
    if (psd && (psd === rel || sidecarPng(psd) === rel)) void refreshFace(id, side)
    // a PSD placed on the layout page this face shows
    else if (pageLinks.get(faceKey(id, side))?.includes(rel)) void refreshFace(id, side)
  }
}

/** Every face record: leaf faces, then disc labels. */
export function allFaces(p: Project): { id: string; side: FaceSide; face: Face }[] {
  return [
    ...p.leaves.flatMap((l) => (['front', 'back'] as FaceSide[]).map((side) => ({ id: l.id, side, face: l.faces[side] }))),
    ...(p.discs ?? []).map((d) => ({ id: d.id, side: 'front' as FaceSide, face: d.face })),
    ...allPockets(p).map(({ pocket }) => ({ id: pocket.id, side: 'front' as FaceSide, face: pocket.face }))
  ]
}

/** After opening a project: rebuild previews older than their PSD. */
export async function syncPreviews(previews: Record<string, { mtime: number; info: import('@shared/types').PsdInfo | null }>) {
  const { dir, project } = S()
  if (!dir || !project) return
  for (const [key, v] of Object.entries(previews)) S().setRuntime(key, { rev: 1, info: v.info })
  const faces = allFaces(project).filter((f) => f.face.psd)
  const stats = await api.fs.stat(dir, faces.map((f) => f.face.psd!))
  faces.forEach(({ id, side }, i) => {
    const pv = previews[faceKey(id, side)]
    // also rebuild previews an older compositor made (e.g. before layer styles were drawn)
    if (stats[i].exists && (!pv || stats[i].mtime > pv.mtime || (pv.info?.renderer ?? 1) < PSD_RENDERER)) void refreshFace(id, side)
  })
}

// ---------------------------------------------------------------- project files
/** Load a project returned by api.project.create / open into the app. */
export async function openResult(r: import('@shared/types').ProjectOpenResult | null) {
  if (!r) return null
  S().load(r.dir, r.project)
  await api.project.watch(r.dir)
  void syncPreviews(r.previews)
  void import('./moodboard').then((M) => M.ensureThumbs())
  S().set('settings', await api.settings.get())
  return r.dir
}

/** Write booklet.json now (autosave normally does this 400 ms after an edit). */
export async function saveNow() {
  const { dir, project } = S()
  if (!dir || !project) return
  await api.project.save(dir, project)
  S().set('dirty', false)
}

export function reloadAllPreviews() {
  const p = P()
  const jobs: Promise<void>[] = []
  for (const f of allFaces(p)) if (f.face.psd) jobs.push(refreshFace(f.id, f.side))
  return Promise.all(jobs).then(() => jobs.length)
}

// ---------------------------------------------------------------- views
export function flipTo(n: number) {
  const p = S().project
  if (!p) return
  S().set('flip', Math.max(0, Math.min(p.leaves.length, n)))
}
/** 3D: slide a disc out of its pocket, or back in. */
export function togglePull(id: string) {
  S().set('pulled', { ...S().pulled, [id]: !S().pulled[id] })
}
export function setLight3d(k: import('./store').Light3D) {
  localStorage.setItem('light3d', k)
  S().set('light3d', k)
}
export function toggleUnfold(id: string) {
  const u = { ...S().unfold }
  u[id] = !u[id]
  S().set('unfold', u)
}
