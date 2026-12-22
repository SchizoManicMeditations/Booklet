// The command registry: every user-level action with a name, a description and a parameter schema.
// The top-bar menus run these, and the MCP server (src/main/mcp.ts) lists and calls exactly the same set,
// so anything you can do from a menu an agent can do too, and vice versa.
import { MATERIAL_PRESETS, RING_PRESETS, SIZE_PRESETS, conflictText, faceFileKind } from '@shared/defaults'
import type { Disc, DiscFinish, FaceSide, FaceSource, FaceStatus, FoldDir, Leaf, Material, MaterialKind, Pocket, PocketOpen, Project, TabEdge, ToolResult, ToolSpec } from '@shared/types'
import { discLabel, discOnFace, discsInPocket, faceKey, faceOf, faceLabel, leafShapes, materialOf, pocketById, pocketInner, pocketLabel, stackThickness, unfoldedWidth } from '../model/geometry'
import { LIGHTS } from '../three/lights'
import type { Light3D } from './store'
import { expectedPx, validate } from '../model/validate'
import * as C from './commands'
import { api, previewUrl, S, useStore, type InspectorTab, type Layout2D, type View } from './store'
import { V, type Overlays, type Tool, type Units } from './view'
import * as M from './moodboard'
import * as Vn from './versions'
import * as T from './collab'

// ---------------------------------------------------------------- schema helpers
type Schema = Record<string, unknown>
type Args = Record<string, unknown>

const str = (description: string, extra: Schema = {}): Schema => ({ type: 'string', description, ...extra })
const num = (description: string, extra: Schema = {}): Schema => ({ type: 'number', description, ...extra })
const int = (description: string, extra: Schema = {}): Schema => ({ type: 'integer', description, ...extra })
const bool = (description: string): Schema => ({ type: 'boolean', description })
const oneOf = (values: readonly string[], description: string): Schema => ({ type: 'string', enum: values, description })

const LEAF = str('Leaf id, 1-based position ("3") or exact name. Default: the selected leaf.')
const SIDE = oneOf(['front', 'back'], 'Face side. Default: the selected side, else front.')
const MATERIAL = str('Material id or exact name.')
const STATUS_IDS = C.STATUSES.map((s) => s.id)
const OVERLAY_KEYS = ['extras', 'artwork', 'bleed', 'trim', 'safe', 'holes', 'ring', 'folds', 'spine', 'labels', 'notes', 'guides', 'grid', 'rulers'] as const
const FOLDOUTS: Record<string, FoldDir[]> = { gatefold: ['front'], roll: ['front', 'front'], accordion: ['front', 'back', 'front'] }

export type Group = 'Query' | 'File' | 'Edit' | 'Add' | 'Leaf' | 'Face' | 'Notes & guides' | 'Material' | 'Binding' | 'Moodboard' | 'View' | 'Versions' | 'Team'

export interface Command {
  name: string
  title: string
  group: Group
  description: string
  params?: Record<string, Schema>
  required?: string[]
  readOnly?: boolean
  /** Works without an open booklet. */
  noProject?: boolean
  run(a: Args): unknown
}

// ---------------------------------------------------------------- argument helpers
const P = (): Project => {
  const p = S().project
  if (!p) throw new Error('No booklet is open. Use open_booklet or new_booklet first.')
  return p
}
function fail(msg: string): never {
  throw new Error(msg)
}
const has = (a: Args, k: string) => a[k] !== undefined && a[k] !== null && a[k] !== ''
function asNum(a: Args, k: string): number | undefined {
  if (!has(a, k)) return undefined
  const v = typeof a[k] === 'string' ? Number(a[k]) : a[k]
  if (typeof v !== 'number' || !Number.isFinite(v)) fail(`${k} must be a number`)
  return v
}
function asBool(a: Args, k: string): boolean | undefined {
  if (!has(a, k)) return undefined
  if (typeof a[k] === 'boolean') return a[k] as boolean
  if (a[k] === 'true') return true
  if (a[k] === 'false') return false
  fail(`${k} must be true or false`)
}
function asStr(a: Args, k: string): string | undefined {
  return has(a, k) ? String(a[k]) : undefined
}
function asEnum<T extends string>(a: Args, k: string, values: readonly T[]): T | undefined {
  const v = asStr(a, k)
  if (v === undefined) return undefined
  if (!values.includes(v as T)) fail(`${k} must be one of: ${values.join(', ')}`)
  return v as T
}

/** Find a leaf by id, 1-based index or name; falls back to the selection. */
export function findLeaf(ref: unknown, required = true): Leaf {
  const p = P()
  if (ref === undefined || ref === null || ref === '') {
    const sel = p.leaves.find((l) => l.id === S().selection.leafId)
    if (sel) return sel
    if (!required && p.leaves.length) return p.leaves[p.leaves.length - 1]
    fail('No leaf given and none selected')
  }
  const s = String(ref).trim()
  const byId = p.leaves.find((l) => l.id === s)
  if (byId) return byId
  if (/^\d+$/.test(s)) {
    const l = p.leaves[Number(s) - 1]
    if (l) return l
    fail(`No leaf at position ${s} (the booklet has ${p.leaves.length})`)
  }
  const byName = p.leaves.filter((l) => l.name.toLowerCase() === s.toLowerCase())
  if (byName.length === 1) return byName[0]
  if (byName.length > 1) fail(`Several leaves are named "${s}"; use the id or position`)
  fail(`No leaf "${s}"`)
}
const sideOf = (a: Args): FaceSide => asEnum(a, 'side', ['front', 'back'] as const) ?? S().selection.side ?? 'front'

export function findMaterial(ref: unknown): Material {
  const p = P()
  const s = String(ref ?? '').trim()
  return (
    p.materials.find((m) => m.id === s) ??
    p.materials.find((m) => m.name.toLowerCase() === s.toLowerCase()) ??
    fail(`No material "${s}". Materials: ${p.materials.map((m) => m.name).join(', ')}`)
  )
}
function sizeFrom(a: Args): { w: number; h: number } | undefined {
  const preset = asStr(a, 'size')
  let w = asNum(a, 'width_mm')
  let h = asNum(a, 'height_mm')
  if (preset) {
    const s = SIZE_PRESETS.find((x) => x.name.toLowerCase() === preset.toLowerCase()) ?? fail(`Unknown size "${preset}". Sizes: ${SIZE_PRESETS.map((x) => x.name).join(', ')}`)
    w ??= s.w
    h ??= s.h
  }
  if (w === undefined && h === undefined) return undefined
  return { w: w ?? fail('width_mm missing'), h: h ?? fail('height_mm missing') }
}
function findNote(id: string) {
  for (const l of P().leaves)
    for (const side of ['front', 'back'] as FaceSide[]) {
      const n = l.faces[side].notes.find((x) => x.id === id)
      if (n) return { leaf: l, side, note: n }
    }
  fail(`No note ${id}`)
}
function findGuide(id: string) {
  for (const l of P().leaves)
    for (const side of ['front', 'back'] as FaceSide[]) {
      const g = l.faces[side].guides?.find((x) => x.id === id)
      if (g) return { leaf: l, side, guide: g }
    }
  fail(`No guide ${id}`)
}

// ---------------------------------------------------------------- summaries
function faceInfo(p: Project, l: Leaf, side: FaceSide) {
  const f = l.faces[side]
  const rt = S().runtime[faceKey(l.id, side)]
  return {
    label: faceLabel(p, l.id, side),
    status: f.status,
    psd: f.psd,
    ...(f.psd && faceFileKind(f.psd) !== 'psd' ? { format: faceFileKind(f.psd), page: (f.page ?? 0) + 1 } : {}),
    source: f.source,
    hasPreview: !!rt?.rev,
    notes: f.notes.length,
    openNotes: f.notes.filter((n) => !n.resolved).length,
    guides: f.guides?.length ?? 0
  }
}
export function leafInfo(p: Project, l: Leaf, detail = false) {
  const m = materialOf(p, l)
  const base = {
    position: p.leaves.indexOf(l) + 1,
    id: l.id,
    name: l.name,
    material: m.name,
    widthMm: l.widthMm,
    heightMm: l.heightMm,
    unfoldedWidthMm: unfoldedWidth(l),
    panels: l.extraPanels.map((x, i) => ({ panel: i + 2, widthMm: x.widthMm, fold: x.fold })),
    punched: l.punched,
    offsetYMm: l.offsetYMm,
    ...(l.cutouts?.length ? { cutouts: l.cutouts.map((c) => ({ id: c.id, xMm: c.xMm, yMm: c.yMm, diameterMm: c.diameterMm, ...(c.label ? { label: c.label } : {}) })) } : {}),
    ...(l.shapes?.length ? { shapes: shapeInfo(l) } : {}),
    ...(l.outline ? { outline: { points: l.outline.points.length, source: l.outline.source } } : {}),
    ...(l.tabs?.length ? { tabs: l.tabs } : {}),
    ...(l.pockets?.length ? { pockets: l.pockets.map((k) => pocketInfo(p, l, k)) } : {}),
    faces: { front: faceInfo(p, l, 'front'), back: faceInfo(p, l, 'back') }
  }
  if (!detail) return base
  return {
    ...base,
    materialId: m.id,
    psdPx: expectedPx(p, l),
    notes: (['front', 'back'] as FaceSide[]).flatMap((side) => l.faces[side].notes.map((n) => ({ side, ...n }))),
    guides: (['front', 'back'] as FaceSide[]).flatMap((side) => (l.faces[side].guides ?? []).map((g) => ({ side, ...g })))
  }
}
/** Shape cuts without their point lists (agents rarely need them; get them from booklet.json). */
function shapeInfo(l: Leaf) {
  const geo = leafShapes(l)
  return (l.shapes ?? []).map((x, i) => {
    const pts = geo[i].contours.flat()
    const w = Math.max(...pts.map((q) => q[0])) - Math.min(...pts.map((q) => q[0]))
    const h = Math.max(...pts.map((q) => q[1])) - Math.min(...pts.map((q) => q[1]))
    return { id: x.id, label: x.label, xMm: x.xMm, yMm: x.yMm, rotationDeg: x.rotationDeg, scale: x.scale, sizeMm: [Math.round(w * 10) / 10, Math.round(h * 10) / 10], contours: x.contours.length, source: x.source }
  })
}
function pocketInfo(p: Project, l: Leaf, k: Pocket) {
  const inner = pocketInner(l, k)
  const m = p.materials.find((x) => x.id === k.materialId)
  const rt = S().runtime[faceKey(k.id, 'front')]
  return {
    id: k.id,
    label: pocketLabel(p, k.id),
    name: k.name,
    side: k.side,
    xMm: k.xMm,
    yMm: k.yMm,
    widthMm: k.widthMm,
    heightMm: k.heightMm,
    open: k.open,
    glueMm: k.glueMm,
    notchMm: k.notchMm,
    innerMm: [Math.round(inner.w * 10) / 10, Math.round(inner.h * 10) / 10],
    material: m?.name,
    discs: discsInPocket(p, k).map((d) => d.name),
    contents: k.contents,
    face: { status: k.face.status, psd: k.face.psd, hasPreview: (rt?.rev ?? 0) > 0 }
  }
}
export function findPocket(ref: unknown) {
  const p = P()
  const all = p.leaves.flatMap((l) => (l.pockets ?? []).map((k) => ({ leaf: l, pocket: k })))
  if (!all.length) fail('The booklet has no pockets. Use add_pocket')
  if (ref === undefined || ref === null || ref === '') return all.find((x) => x.pocket.id === S().selection.pocketId) ?? fail('No pocket given and none selected')
  const s = String(ref).trim()
  const n = /^(?:pk)?(\d+)$/i.exec(s)
  return (
    all.find((x) => x.pocket.id === s) ??
    (n ? all[Number(n[1]) - 1] : undefined) ??
    all.find((x) => x.pocket.name.toLowerCase() === s.toLowerCase()) ??
    fail(`No pocket "${s}". Pockets: ${all.map((x) => `${pocketLabel(p, x.pocket.id)} ${x.pocket.name}`).join(', ')}`)
  )
}
const POCKET = str('Pocket id, label ("PK1"), 1-based position or exact name. Default: the selected pocket.')
/** A face of a leaf, or (with disc / pocket given) a disc label or pocket sheet. */
function faceTarget(a: Args): { id: string; side: FaceSide } {
  if (has(a, 'disc')) return { id: findDisc(a.disc).id, side: 'front' }
  if (has(a, 'pocket')) return { id: findPocket(a.pocket).pocket.id, side: 'front' }
  return { id: findLeaf(a.leaf).id, side: sideOf(a) }
}
const FACE_TARGET = {
  leaf: str('Leaf id, 1-based position ("3") or exact name. Default: the selected leaf.'),
  side: oneOf(['front', 'back'], 'Face side. Default: the selected side, else front.'),
  disc: str('Instead of a leaf face: this disc\'s label (id, "CD1", position or name).'),
  pocket: str('Instead of a leaf face: this pocket sheet (id, "PK1", position or name).')
}
const POCKET_PARAMS: Record<string, Schema> = {
  name: str('Name.'),
  side: oneOf(['front', 'back'], 'Which face of the leaf it is glued on.'),
  x_mm: num('Centre, mm from the binding edge (unfolded).'),
  y_mm: num('Centre, mm from the spine centre (+ = down).'),
  width_mm: num('Width of the pocket sheet.'),
  height_mm: num('Height of the pocket sheet.'),
  open: oneOf(['fore', 'top', 'bottom', 'binding'], 'The open edge; the other three are glued.'),
  glue_mm: num('Glue strip width on the closed edges (5).'),
  notch_mm: num('Thumb notch Ø on the opening edge (0 = none).'),
  material: str('Pocket sheet material (id or name), e.g. Clear PVC 0.2.'),
  status: oneOf(STATUS_IDS, 'Status of the pocket sheet art.'),
  put_disc: str('Move this disc (id / CD1 / name) into the pocket.')
}
function applyPocket(id: string, a: Args) {
  const n = (k: string) => asNum(a, k)
  const side = asEnum<FaceSide>(a, 'side', ['front', 'back'])
  const open = asEnum<PocketOpen>(a, 'open', ['fore', 'top', 'bottom', 'binding'])
  const status = asEnum<FaceStatus>(a, 'status', STATUS_IDS)
  const mat = has(a, 'material') ? findMaterial(a.material).id : undefined
  for (const k of ['width_mm', 'height_mm']) if ((n(k) ?? 1) <= 0) fail(`${k} must be positive`)
  C.updatePocket(id, (k) => {
    if (has(a, 'name')) k.name = String(a.name)
    if (side) k.side = side
    if (n('x_mm') !== undefined) k.xMm = n('x_mm')!
    if (n('y_mm') !== undefined) k.yMm = n('y_mm')!
    if (n('width_mm') !== undefined) k.widthMm = n('width_mm')!
    if (n('height_mm') !== undefined) k.heightMm = n('height_mm')!
    if (open) k.open = open
    if (n('glue_mm') !== undefined) k.glueMm = Math.max(0, n('glue_mm')!)
    if (n('notch_mm') !== undefined) k.notchMm = Math.max(0, n('notch_mm')!)
    if (mat) k.materialId = mat
    if (status) k.face.status = status
  })
  if (has(a, 'put_disc')) C.discIntoPocket(findDisc(a.put_disc).id, id)
}
const EDGES = ['fore', 'top', 'bottom'] as const

const DISC = str('Disc id, 1-based position ("1"), label ("CD1") or exact name. Default: the selected disc, else the first.')
export function findDisc(ref: unknown): Disc {
  const ds = P().discs ?? []
  if (!ds.length) fail('The booklet has no discs. Use add_disc')
  if (ref === undefined || ref === null || ref === '') return ds.find((d) => d.id === S().selection.discId) ?? ds[0]
  const s = String(ref).trim()
  const n = /^(?:cd)?(\d+)$/i.exec(s)
  return (
    ds.find((d) => d.id === s) ??
    (n ? ds[Number(n[1]) - 1] : undefined) ??
    ds.find((d) => d.name.toLowerCase() === s.toLowerCase()) ??
    fail(`No disc "${s}". Discs: ${ds.map((d) => d.name).join(', ')}`)
  )
}
function discInfo(p: Project, d: Disc) {
  const on = discOnFace(p, d)
  const rt = S().runtime[faceKey(d.id, 'front')]
  return {
    id: d.id,
    label: discLabel(p, d.id),
    name: d.name,
    diameterMm: d.diameterMm,
    holeMm: d.holeMm,
    hubMm: d.hubMm,
    printMm: [d.printInnerMm, d.printOuterMm],
    finish: d.finish,
    whiteBase: d.whiteBase,
    holder: on ? { leaf: on.leaf.name, leafId: on.leaf.id, side: d.holder.side, xMm: d.holder.xMm, yMm: d.holder.yMm } : null,
    label_face: { status: d.face.status, psd: d.face.psd, source: d.face.source, hasPreview: (rt?.rev ?? 0) > 0 },
    psdPx: { w: Math.round(((d.diameterMm + 4) * 300) / 25.4), h: Math.round(((d.diameterMm + 4) * 300) / 25.4) }
  }
}
const DISC_PARAMS: Record<string, Schema> = {
  name: str('Name.'),
  leaf: str('Holder leaf (its pocket page): id, position or name; "none" = beside the booklet.'),
  side: oneOf(['front', 'back'], "Which face of the holder leaf it lies on. On a clear pocket leaf, 'back' shows it through the PVC."),
  x_mm: num('Centre, mm from the binding edge.'),
  y_mm: num('Centre, mm from the spine centre (+ = down).'),
  diameter_mm: num('Disc Ø (120 CD, 80 mini CD).'),
  hole_mm: num('Centre hole Ø (15).'),
  hub_mm: num('Clear hub Ø (33).'),
  print_inner_mm: num('Print area inner Ø (38; 23 if the plant prints into the hub).'),
  print_outer_mm: num('Print area outer Ø (118).'),
  finish: oneOf(['silver', 'gold', 'black'], 'Metal layer colour.'),
  white_base: bool('White flood under the art; false = unprinted areas show the metal.'),
  status: oneOf(STATUS_IDS, 'Label status.'),
  psd: str('Use this existing PSD (project-relative, e.g. faces/cd1-label.psd) as the label art.')
}
function applyDisc(d: Disc, a: Args) {
  const n = (k: string) => asNum(a, k)
  const finish = asEnum<DiscFinish>(a, 'finish', ['silver', 'gold', 'black'])
  const side = asEnum<FaceSide>(a, 'side', ['front', 'back'])
  const status = asEnum<FaceStatus>(a, 'status', STATUS_IDS)
  const leafRef = asStr(a, 'leaf')
  const holderId = leafRef === undefined ? undefined : leafRef.toLowerCase() === 'none' ? null : findLeaf(leafRef).id
  const wb = asBool(a, 'white_base')
  const psd = asStr(a, 'psd')
  if (psd && (!/\.ps[db]$/i.test(psd) || psd.startsWith('/') || psd.includes('..'))) fail('psd must be a project-relative .psd path like faces/cd1-label.psd')
  C.updateDisc(d.id, (x) => {
    if (has(a, 'name')) x.name = String(a.name)
    if (holderId !== undefined) x.holder.leafId = holderId
    if (side) x.holder.side = side
    if (n('x_mm') !== undefined) x.holder.xMm = n('x_mm')!
    if (n('y_mm') !== undefined) x.holder.yMm = n('y_mm')!
    if (n('diameter_mm') !== undefined) x.diameterMm = n('diameter_mm')!
    if (n('hole_mm') !== undefined) x.holeMm = n('hole_mm')!
    if (n('hub_mm') !== undefined) x.hubMm = n('hub_mm')!
    if (n('print_inner_mm') !== undefined) x.printInnerMm = n('print_inner_mm')!
    if (n('print_outer_mm') !== undefined) x.printOuterMm = n('print_outer_mm')!
    if (finish) x.finish = finish
    if (wb !== undefined) x.whiteBase = wb
    if (status) x.face.status = status
    if (psd) x.face.psd = psd
  })
  if (psd) void C.refreshFace(d.id, 'front')
}
const materialInfo = (m: Material, p: Project) => ({ ...m, usedBy: p.leaves.filter((l) => l.materialId === m.id).length })

function stateInfo() {
  const s = S()
  const v = V()
  return {
    open: !!s.project,
    dir: s.dir,
    view: s.view,
    layout: s.layout2d,
    arrange: s.arrange2d,
    selection: s.selection,
    page3d: s.flip,
    view3d: { lighting: s.light3d, exploded: s.explode, xray: s.xray },
    inspectorTab: s.tab,
    tool: v.tool,
    units: v.units,
    snap: v.snap,
    overlays: v.overlays,
    undo: { steps: s.past.length, redo: s.future.length },
    unsaved: s.dirty
  }
}

async function blobToBase64(b: Blob) {
  const buf = new Uint8Array(await b.arrayBuffer())
  let s = ''
  for (let i = 0; i < buf.length; i += 0x8000) s += String.fromCharCode(...buf.subarray(i, i + 0x8000))
  return btoa(s)
}

// ---------------------------------------------------------------- the commands
const CMDS: Command[] = [
  // ---------------- query
  {
    name: 'get_booklet',
    title: 'Get booklet',
    group: 'Query',
    readOnly: true,
    description: 'Summary of the open booklet: leaves in order (size, material, foldout panels, face status / PSD / notes), materials, binding, stack thickness and app state.',
    run: () => {
      const p = P()
      return {
        name: p.name,
        dir: S().dir,
        notes: p.notes,
        leaves: p.leaves.map((l) => leafInfo(p, l)),
        discs: (p.discs ?? []).map((d) => discInfo(p, d)),
        materials: p.materials.map((m) => ({ id: m.id, name: m.name, kind: m.kind, gsm: m.gsm, thicknessMm: m.thicknessMm })),
        binding: p.binding,
        stackThicknessMm: Math.round(stackThickness(p) * 100) / 100,
        state: stateInfo()
      }
    }
  },
  {
    name: 'get_leaf',
    title: 'Get leaf',
    group: 'Query',
    readOnly: true,
    description: 'Everything about one leaf, including its notes, guides and the PSD pixel size it needs.',
    params: { leaf: LEAF },
    run: (a) => {
      const p = P()
      const l = findLeaf(a.leaf)
      const mood = (p.moodboard?.items ?? []).filter((it) => M.linksTo(it, l.id))
      return { ...leafInfo(p, l, true), moodboard: mood.map((it) => M.itemSummary(p, it, { comments: false })) }
    }
  },
  {
    name: 'list_faces',
    title: 'List faces',
    group: 'Query',
    readOnly: true,
    description: 'Every face (two per leaf) in reading order with label (e.g. 03F), status, art file (PSD, vector file or layout document + page) and note counts.',
    params: { status: oneOf(STATUS_IDS, 'Only faces with this status.') },
    run: (a) => {
      const p = P()
      const st = asEnum(a, 'status', STATUS_IDS)
      return p.leaves
        .flatMap((l) => (['front', 'back'] as FaceSide[]).map((side) => ({ leaf: l.name, leafId: l.id, side, ...faceInfo(p, l, side) })))
        .filter((f) => !st || f.status === st)
    }
  },
  {
    name: 'list_materials',
    title: 'List materials',
    group: 'Query',
    readOnly: true,
    description: 'All materials with physical and print settings and how many leaves use each.',
    run: () => P().materials.map((m) => materialInfo(m, P()))
  },
  {
    name: 'list_presets',
    title: 'List presets',
    group: 'Query',
    readOnly: true,
    noProject: true,
    description: 'Built-in size presets, ring binding presets and material presets.',
    run: () => ({ sizes: SIZE_PRESETS, rings: RING_PRESETS.map((r) => ({ name: r.name, ...r.binding })), materials: MATERIAL_PRESETS.map((m) => m.name) })
  },
  {
    name: 'list_notes',
    title: 'List notes',
    group: 'Query',
    readOnly: true,
    description: 'Notes pinned on faces, optionally only unresolved ones. x / y are mm from the trim top-left as seen.',
    params: { open_only: bool('Only unresolved notes.') },
    run: (a) => {
      const p = P()
      const open = asBool(a, 'open_only')
      return p.leaves.flatMap((l) =>
        (['front', 'back'] as FaceSide[]).flatMap((side) =>
          l.faces[side].notes.filter((n) => !open || !n.resolved).map((n) => ({ face: faceLabel(p, l.id, side), leafId: l.id, side, ...n }))
        )
      )
    }
  },
  {
    name: 'get_state',
    title: 'Get app state',
    group: 'Query',
    readOnly: true,
    noProject: true,
    description: 'View mode, layout, selection, current 3D page, tool, units, overlays and undo depth.',
    run: () => stateInfo()
  },
  {
    name: 'validate',
    title: 'Run checks',
    group: 'Query',
    readOnly: true,
    description: 'Physical checks: holes outside leaves, foldout clearance, ring capacity, PSD size mismatches, missing art.',
    run: () => {
      const p = P()
      const issues = validate(p, S().runtime)
      return { ok: !issues.some((i) => i.level === 'error'), issues }
    }
  },
  {
    name: 'get_render',
    title: 'Get face render',
    group: 'Query',
    readOnly: true,
    description: 'The composited preview image of one face (PNG, long side up to 2400 px). Needs a saved PSD.',
    params: { leaf: LEAF, side: SIDE },
    run: async (a) => {
      const l = findLeaf(a.leaf)
      const side = sideOf(a)
      const key = faceKey(l.id, side)
      const rev = S().runtime[key]?.rev
      if (!rev) fail(`${faceLabel(P(), l.id, side)} has no preview yet${l.faces[side].psd ? ' (try reload_preview)' : ' (no PSD: use create_psd)'}`)
      const res = await fetch(previewUrl(S().dir!, key, rev))
      if (!res.ok) fail('Preview not found on disk')
      return { image: await blobToBase64(await res.blob()) } satisfies ToolResult
    }
  },
  {
    name: 'psd_info',
    title: 'PSD info',
    group: 'Query',
    readOnly: true,
    description: 'What the face PSD contains: pixel size, layers, embedded composite, adjustment layers, which source was used.',
    params: { leaf: LEAF, side: SIDE },
    run: (a) => {
      const l = findLeaf(a.leaf)
      const side = sideOf(a)
      return { psd: l.faces[side].psd, expectedPx: expectedPx(P(), l), info: S().runtime[faceKey(l.id, side)]?.info ?? null }
    }
  },

  // ---------------- file
  {
    name: 'new_booklet',
    title: 'New booklet',
    group: 'File',
    noProject: true,
    description: 'Create a booklet folder <parent_dir>/<name> with a starter structure and open it. Without parent_dir a folder dialog opens.',
    params: { name: str('Booklet name (also the folder name).'), parent_dir: str('Folder to create it in. ~ is allowed.') },
    required: ['name'],
    run: async (a) => {
      const dir = await C.openResult(await api.project.create(asStr(a, 'name') ?? 'Untitled booklet', asStr(a, 'parent_dir')))
      return dir ? { dir } : fail('Cancelled')
    }
  },
  {
    name: 'open_booklet',
    title: 'Open booklet',
    group: 'File',
    noProject: true,
    description: 'Open a booklet folder (one that contains booklet.json). Without dir a folder dialog opens.',
    params: { dir: str('Absolute path of the booklet folder.') },
    run: async (a) => {
      const dir = await C.openResult(await api.project.open(asStr(a, 'dir')))
      return dir ? { dir } : fail('Not opened')
    }
  },
  {
    name: 'list_recent',
    title: 'Recent booklets',
    group: 'File',
    readOnly: true,
    noProject: true,
    description: 'Recently opened booklet folders.',
    run: () => S().settings.recent
  },
  {
    name: 'save',
    title: 'Save',
    group: 'File',
    description: 'Write booklet.json now. (Every change is also autosaved after 400 ms.)',
    run: async () => (await C.saveNow(), { saved: S().dir })
  },
  {
    name: 'close_booklet',
    title: 'Close booklet',
    group: 'File',
    description: 'Save and close the open booklet, back to the welcome screen.',
    run: async () => {
      await C.saveNow()
      S().close()
    }
  },
  {
    name: 'reload_previews',
    title: 'Reload all previews',
    group: 'File',
    description: 'Re-read every face PSD and rebuild the 2D / 3D previews.',
    run: async () => ({ reloaded: await C.reloadAllPreviews() })
  },
  {
    name: 'reveal_project_folder',
    title: 'Reveal project folder',
    group: 'File',
    description: 'Show the booklet folder in the file manager.',
    run: () => api.editor.reveal(S().dir!, 'booklet.json')
  },
  {
    name: 'set_project',
    title: 'Set project info',
    group: 'File',
    description: 'Rename the booklet or replace its project notes.',
    params: { name: str('New booklet name.'), notes: str('Project notes (free text).') },
    run: (a) => {
      const name = asStr(a, 'name')
      const notes = a.notes === undefined ? undefined : String(a.notes ?? '')
      C.edit((d) => {
        if (name) d.name = name
        if (notes !== undefined) d.notes = notes
      })
    }
  },
  {
    name: 'set_preferences',
    title: 'Set preferences',
    group: 'File',
    noProject: true,
    description: 'Per-machine preferences: the PSD editor command ({file} is replaced by the path; empty = system default) and the author name on notes.',
    params: { editor_command: str('e.g. "photocraft" or "gimp {file}". Empty string = system default.'), author: str('Name stamped on new notes.') },
    run: async (a) => {
      const patch: Record<string, string> = {}
      if (a.editor_command !== undefined) patch.editorCommand = String(a.editor_command ?? '')
      if (has(a, 'author')) patch.author = String(a.author)
      const s = await api.settings.set(patch)
      S().set('settings', s)
      return { editorCommand: s.editorCommand, author: s.author }
    }
  },

  // ---------------- edit
  { name: 'undo', title: 'Undo', group: 'Edit', description: 'Undo the last change.', run: () => (S().undo(), { undoLeft: S().past.length }) },
  { name: 'redo', title: 'Redo', group: 'Edit', description: 'Redo the last undone change.', run: () => (S().redo(), { redoLeft: S().future.length }) },
  {
    name: 'select',
    title: 'Select',
    group: 'Edit',
    description: 'Select a leaf (and face side), or a disc; the inspector, outliner and Leaf / Face menus follow it.',
    params: { leaf: LEAF, side: SIDE, disc: DISC },
    run: (a) => {
      if (has(a, 'disc')) {
        const d = findDisc(a.disc)
        S().select({ discId: d.id })
        return { discId: d.id }
      }
      const l = findLeaf(a.leaf)
      S().select({ leafId: l.id, side: sideOf(a) })
      return { leafId: l.id, side: S().selection.side }
    }
  },
  {
    name: 'batch',
    title: 'Batch',
    group: 'Edit',
    description: 'Run several commands in order as ONE undo step. Stops at the first error and reports how far it got.',
    params: {
      steps: {
        type: 'array',
        description: 'Commands to run, e.g. [{"tool":"add_leaf","args":{"size":"A6"}},{"tool":"set_status","args":{"status":"wip"}}]',
        items: { type: 'object', properties: { tool: { type: 'string' }, args: { type: 'object' } }, required: ['tool'] }
      },
      quiet: bool('Return only how many steps ran (and the error, if any) instead of every step\'s full result. Saves tokens on big batches.')
    },
    required: ['steps'],
    run: async (a) => {
      const steps = Array.isArray(a.steps) ? (a.steps as { tool?: string; args?: Args }[]) : fail('steps must be an array')
      const before = S().project
      const pastBefore = S().past
      const results: unknown[] = []
      let error: string | undefined
      for (const [i, st] of steps.entries()) {
        const cmd = CMDS.find((c) => c.name === st.tool)
        if (!cmd || cmd.name === 'batch') {
          error = `step ${i + 1}: unknown or nested tool "${st.tool}"`
          break
        }
        try {
          results.push((await exec(cmd, st.args ?? {}, true)) ?? "ok")
        } catch (err) {
          error = `step ${i + 1} (${st.tool}): ${err instanceof Error ? err.message : err}`
          break
        }
      }
      // collapse everything the batch did into one undo step
      const after = S().project
      if (before && after && after !== before && S().project === after)
        useStore.setState({ past: [...pastBefore.slice(-199), before], future: [] })
      if (asBool(a, 'quiet')) return { done: results.length, of: steps.length, ...(error ? { error } : {}) }
      return { done: results.length, of: steps.length, results, ...(error ? { error } : {}) }
    }
  },

  // ---------------- add
  {
    name: 'add_leaf',
    title: 'Add leaf',
    group: 'Add',
    description: 'Insert a new leaf. By default after the selected leaf, with its size and material.',
    params: {
      after: str('Insert after this leaf (id / position / name).'),
      before: str('Insert before this leaf instead.'),
      at_end: bool('Append at the end of the booklet.'),
      name: str('Leaf name.'),
      size: str(`Size preset: ${SIZE_PRESETS.map((s) => s.name).join(', ')}.`),
      width_mm: num('Base panel width (overrides size).'),
      height_mm: num('Height (overrides size).'),
      material: MATERIAL,
      foldout: oneOf(['none', 'gatefold', 'roll', 'accordion'], 'Start as a foldout: gatefold = 1 extra panel, roll = 2 folding the same way, accordion = 3 alternating.')
    },
    run: (a) => {
      const p = P()
      const size = sizeFrom(a)
      const mat = has(a, 'material') ? findMaterial(a.material).id : undefined
      let id: string
      if (has(a, 'before')) id = C.insertLeafBefore(findLeaf(a.before).id, size, mat)
      else {
        const after = asBool(a, 'at_end') ? p.leaves[p.leaves.length - 1].id : has(a, 'after') ? findLeaf(a.after).id : S().selection.leafId
        id = C.addLeaf(after, size, mat)
      }
      const name = asStr(a, 'name')
      if (name) C.editLeaf(id, (l) => void (l.name = name))
      for (const dir of FOLDOUTS[asEnum(a, 'foldout', ['none', 'gatefold', 'roll', 'accordion'] as const) ?? 'none'] ?? []) C.addPanel(id, dir)
      return leafInfo(P(), findLeaf(id))
    }
  },
  {
    name: 'duplicate_leaf',
    title: 'Duplicate leaf',
    group: 'Add',
    description: 'Copy a leaf (structure, material, status; not its PSDs or notes) right after it.',
    params: { leaf: LEAF },
    run: (a) => ({ id: C.duplicateLeaf(findLeaf(a.leaf).id) })
  },
  {
    name: 'add_fold',
    title: 'Add foldout panel',
    group: 'Add',
    description: 'Add a foldout panel at the fore edge of a leaf (the plan\'s add_fold).',
    params: { leaf: LEAF, fold: oneOf(['front', 'back'], 'Which side it folds toward. Default front.'), width_mm: num('Panel width. Default: 4 mm narrower than the previous panel.') },
    run: (a) => {
      const l = findLeaf(a.leaf)
      C.addPanel(l.id, asEnum(a, 'fold', ['front', 'back'] as const) ?? 'front')
      const w = asNum(a, 'width_mm')
      if (w !== undefined) C.editLeaf(l.id, (x) => void (x.extraPanels[x.extraPanels.length - 1].widthMm = w))
      return leafInfo(P(), findLeaf(l.id)).panels
    }
  },
  {
    name: 'add_material',
    title: 'Add material',
    group: 'Add',
    description: 'Create a material, copied from an existing one or a preset, then optionally adjusted (same fields as update_material).',
    params: { base: str('Material (id / name) or preset name to copy. Default: the first material.'), name: str('Name of the new material.'), ...materialParams() },
    run: (a) => {
      const base = asStr(a, 'base')
      let src: Material | undefined
      if (base) {
        const p = P()
        src =
          p.materials.find((m) => m.id === base || m.name.toLowerCase() === base.toLowerCase()) ??
          (() => {
            const pr = MATERIAL_PRESETS.find((m) => m.name.toLowerCase() === base.toLowerCase())
            return pr ? ({ ...structuredClone(pr), id: '' } as Material) : fail(`No material or preset "${base}"`)
          })()
      }
      const id = C.addMaterial(src)
      applyMaterial(id, { ...a, name: asStr(a, 'name') ?? (src ? `${src.name} copy` : 'New material') })
      return materialInfo(findMaterial(id), P())
    }
  },
  {
    name: 'add_note',
    title: 'Add note',
    group: 'Add',
    description: 'Pin a note on a face. x / y are mm from the trim top-left as you see the face. Default: the face centre.',
    params: { leaf: LEAF, side: SIDE, x: num('mm from the left trim edge.'), y: num('mm from the top trim edge.'), text: str('Note text.') },
    required: ['text'],
    run: (a) => {
      const l = findLeaf(a.leaf)
      const id = C.addNote(l.id, sideOf(a), asNum(a, 'x') ?? unfoldedWidth(l) / 2, asNum(a, 'y') ?? l.heightMm / 2, asStr(a, 'text') ?? '')
      return { id }
    }
  },
  {
    name: 'add_guide',
    title: 'Add guide',
    group: 'Add',
    description: 'Add a ruler guide to a face: v = vertical line at x mm, h = horizontal at y mm (from the trim top-left). Written into new PSD templates.',
    params: { leaf: LEAF, side: SIDE, axis: oneOf(['v', 'h'], 'v = vertical, h = horizontal.'), mm: num('Position in mm from the trim edge.') },
    required: ['axis', 'mm'],
    run: (a) => ({ id: C.addGuide(findLeaf(a.leaf).id, sideOf(a), asEnum(a, 'axis', ['v', 'h'] as const)!, asNum(a, 'mm') ?? fail('mm missing')) })
  },
  {
    name: 'add_cutout',
    title: 'Add cut-out',
    group: 'Add',
    description:
      'Drill / die-cut a circle through one leaf or a run of leaves. x_mm = centre from the binding edge; y_mm = centre from the spine centre (+ = down, the same axis as ring positions), so one x / y lines up through leaves of any size. Give y_top_mm instead to measure from the top of the first leaf. diameters_mm gives each leaf its own size (e.g. a hole that shrinks page by page); otherwise every leaf gets diameter_mm.',
    params: {
      leaf: LEAF,
      from: str('First leaf of a run (id / position / name). Use with to.'),
      to: str('Last leaf of the run, inclusive.'),
      x_mm: num('Centre x, mm from the binding edge (unfolded).'),
      y_mm: num('Centre y, mm from the spine centre (+ = down).'),
      y_top_mm: num('Centre y, mm from the top edge of the first leaf (alternative to y_mm).'),
      diameter_mm: num('Diameter.'),
      diameters_mm: { type: 'array', items: { type: 'number' }, description: 'One diameter per leaf of the run, in order (the last one repeats).' },
      label: str('Name, e.g. "burr hole".')
    },
    required: ['x_mm'],
    run: (a) => {
      const p = P()
      let leaves: Leaf[]
      if (has(a, 'from') || has(a, 'to')) {
        const i0 = p.leaves.indexOf(findLeaf(a.from ?? a.to))
        const i1 = p.leaves.indexOf(findLeaf(a.to ?? a.from))
        leaves = p.leaves.slice(Math.min(i0, i1), Math.max(i0, i1) + 1)
      } else leaves = [findLeaf(a.leaf)]
      const x = asNum(a, 'x_mm')!
      let y = asNum(a, 'y_mm')
      const yTop = asNum(a, 'y_top_mm')
      if (y === undefined && yTop !== undefined) y = yTop - leaves[0].heightMm / 2 + leaves[0].offsetYMm
      if (y === undefined) fail('y_mm or y_top_mm missing')
      const list = Array.isArray(a.diameters_mm) ? (a.diameters_mm as unknown[]).map(Number) : [asNum(a, 'diameter_mm') ?? fail('diameter_mm missing')]
      if (!list.length || list.some((d) => !Number.isFinite(d) || d <= 0)) fail('Diameters must be positive numbers')
      const ids = C.addCutout(leaves.map((l) => l.id), x, y, list, asStr(a, 'label'))
      return { added: ids.map((id, i) => ({ id, leaf: leaves[i].name, diameterMm: list[Math.min(i, list.length - 1)] })) }
    }
  },

  // ---------------- leaf
  {
    name: 'set_leaf',
    title: 'Edit leaf',
    group: 'Leaf',
    description: 'Change a leaf: name, material, size (preset or mm), vertical offset, punched for the rings.',
    params: {
      leaf: LEAF,
      name: str('New name.'),
      material: MATERIAL,
      size: str('Size preset name.'),
      width_mm: num('Base panel width.'),
      height_mm: num('Height.'),
      offset_y_mm: num('Vertical offset of the leaf centre from the spine centre (+ = down).'),
      punched: bool('Has ring holes (false = loose insert).')
    },
    run: (a) => {
      const l = findLeaf(a.leaf)
      const name = asStr(a, 'name')
      const mat = has(a, 'material') ? findMaterial(a.material).id : undefined
      const size = has(a, 'size') ? sizeFrom(a) : undefined
      const w = asNum(a, 'width_mm')
      const h = asNum(a, 'height_mm')
      const off = asNum(a, 'offset_y_mm')
      const punched = asBool(a, 'punched')
      if ((w ?? size?.w ?? 1) <= 0 || (h ?? size?.h ?? 1) <= 0) fail('Sizes must be positive')
      C.editLeaf(l.id, (x) => {
        if (name) x.name = name
        if (mat) x.materialId = mat
        if (size) Object.assign(x, { widthMm: size.w, heightMm: size.h })
        if (w !== undefined) x.widthMm = w
        if (h !== undefined) x.heightMm = h
        if (off !== undefined) x.offsetYMm = off
        if (punched !== undefined) x.punched = punched
      })
      return leafInfo(P(), findLeaf(l.id))
    }
  },
  {
    name: 'set_material',
    title: 'Set leaf material',
    group: 'Leaf',
    description: 'Assign a material to a leaf.',
    params: { leaf: LEAF, material: MATERIAL },
    required: ['material'],
    run: (a) => C.setMaterial(findLeaf(a.leaf).id, findMaterial(a.material).id)
  },
  {
    name: 'set_panel',
    title: 'Edit foldout panel',
    group: 'Leaf',
    description: 'Change a foldout panel. Panel 1 is the base panel on the rings, so extra panels start at 2.',
    params: { leaf: LEAF, panel: int('Panel number, 2 or more.'), width_mm: num('Panel width.'), fold: oneOf(['front', 'back'], 'Fold direction.') },
    required: ['panel'],
    run: (a) => {
      const l = findLeaf(a.leaf)
      const k = (asNum(a, 'panel') ?? 0) - 2
      if (k < 0 || k >= l.extraPanels.length) fail(`Panel must be 2…${l.extraPanels.length + 1}`)
      const w = asNum(a, 'width_mm')
      const fold = asEnum(a, 'fold', ['front', 'back'] as const)
      C.editLeaf(l.id, (x) => {
        if (w !== undefined) x.extraPanels[k].widthMm = w
        if (fold) x.extraPanels[k].fold = fold
      })
      return leafInfo(P(), findLeaf(l.id)).panels
    }
  },
  {
    name: 'remove_fold',
    title: 'Remove last foldout panel',
    group: 'Leaf',
    description: 'Remove the outermost foldout panel of a leaf.',
    params: { leaf: LEAF },
    run: (a) => {
      const l = findLeaf(a.leaf)
      if (!l.extraPanels.length) fail(`${l.name} has no foldout panels`)
      C.removePanel(l.id)
    }
  },
  {
    name: 'move_leaf',
    title: 'Move leaf',
    group: 'Leaf',
    description: 'Reorder a leaf: to a 1-based position, or by a relative step (-1 = up one).',
    params: { leaf: LEAF, to: int('New 1-based position.'), by: int('Relative move, e.g. -1 or 2.') },
    run: (a) => {
      const l = findLeaf(a.leaf)
      const to = asNum(a, 'to')
      const by = asNum(a, 'by')
      if (to !== undefined) C.moveLeaf(l.id, to - 1)
      else if (by !== undefined) C.moveLeafBy(l.id, by)
      else fail('Give to or by')
      return { position: P().leaves.findIndex((x) => x.id === l.id) + 1 }
    }
  },
  {
    name: 'delete_leaf',
    title: 'Delete leaf',
    group: 'Leaf',
    description: 'Remove a leaf from the booklet. Its PSD files stay on disk; undo brings it back.',
    params: { leaf: LEAF },
    run: async (a) => {
      const l = findLeaf(a.leaf)
      if (P().leaves.length <= 1) fail('A booklet needs at least one leaf')
      await C.deleteLeaf(l.id)
    }
  },

  // ---------------- face
  {
    name: 'set_status',
    title: 'Set face status',
    group: 'Face',
    description: 'Progress status of a face: idea ○, sketch ◔, wip ◑, final ●, approved ✓.',
    params: { leaf: LEAF, side: SIDE, status: oneOf(STATUS_IDS, 'New status.') },
    required: ['status'],
    run: (a) => C.setStatus(findLeaf(a.leaf).id, sideOf(a), asEnum<FaceStatus>(a, 'status', STATUS_IDS)!)
  },
  {
    name: 'set_face_source',
    title: 'Set image source',
    group: 'Face',
    description: 'Where the preview image comes from: auto, layers (composite in app), composite (embedded in PSD), png (sidecar export).',
    params: { leaf: LEAF, side: SIDE, source: oneOf(['auto', 'layers', 'composite', 'png'], 'Image source.') },
    required: ['source'],
    run: async (a) => {
      const l = findLeaf(a.leaf)
      const side = sideOf(a)
      const v = asEnum<FaceSource>(a, 'source', ['auto', 'layers', 'composite', 'png'])!
      C.editLeaf(l.id, (x) => void (x.faces[side].source = v))
      if (l.faces[side].psd) await C.refreshFace(l.id, side)
    }
  },
  {
    name: 'add_disc',
    title: 'Add disc',
    group: 'Add',
    description:
      'Add a CD (120 mm, 15 mm hole, clear hub 33, print 38–118 unless given). Without leaf it goes into the first leaf named "…pocket…" that has no disc. It shows in 2D (Discs row), in 3D lying on its holder leaf, and gets its own label PSD.',
    params: DISC_PARAMS,
    run: (a) => {
      const id = C.addDisc(asStr(a, 'name'))
      const d = findDisc(id)
      applyDisc(d, { ...a, name: undefined })
      return discInfo(P(), findDisc(id))
    }
  },
  {
    name: 'set_disc',
    title: 'Set disc',
    group: 'Leaf',
    description: 'Change a disc: name, holder leaf / side / position, zones (diameters), finish, white base, label status.',
    params: { disc: DISC, ...DISC_PARAMS },
    run: (a) => {
      const d = findDisc(a.disc)
      applyDisc(d, a)
      return discInfo(P(), findDisc(d.id))
    }
  },
  {
    name: 'delete_disc',
    title: 'Delete disc',
    group: 'Leaf',
    description: 'Remove a disc (its label PSD is kept).',
    params: { disc: DISC },
    required: ['disc'],
    run: (a) => {
      const d = findDisc(a.disc)
      C.deleteDisc(d.id)
      return { deleted: d.id }
    }
  },
  {
    name: 'slide_disc',
    title: 'Slide disc out / in',
    group: 'View',
    description: '3D: slide a disc out of its pocket toward the fore edge, or back in. View state only.',
    params: { disc: DISC, out: bool('true = out, false = in. Default: toggle.') },
    run: (a) => {
      const d = findDisc(a.disc)
      const out = asBool(a, 'out')
      if (out === undefined || out !== !!S().pulled[d.id]) C.togglePull(d.id)
      return { out: !!S().pulled[d.id] }
    }
  },
  {
    name: 'disc_psd',
    title: 'Disc label PSD',
    group: 'Face',
    description: 'Create the label PSD template for a disc (print ring, hub, hole drawn in _holes) and optionally open it in the editor. Saving it updates 2D and 3D.',
    params: { disc: DISC, open: bool('Also open it in the editor.'), overwrite: bool('Replace an existing PSD (the user is asked).') },
    run: async (a) => {
      const d = findDisc(a.disc)
      if (asBool(a, 'open')) {
        await C.openFace(d.id, 'front')
        return { psd: findDisc(d.id).face.psd }
      }
      const rel = await C.createPsd(d.id, 'front', asBool(a, 'overwrite') ?? false)
      return rel ? { psd: rel } : fail('Not created (cancelled)')
    }
  },
  {
    name: 'add_pocket',
    title: 'Add pocket',
    group: 'Add',
    description:
      'Glue a pocket onto a leaf face: a second sheet (own material, own printable PSD) open along one edge, glue strips on the others. Default: a 128 × 132 clear PVC CD pocket (room for a 120 mm disc) on the back of the base panel, clear of the rings, open at the fore edge. Discs whose holder is the same leaf and side and whose centre is inside the pocket are its contents; checks test that they fit and can come out.',
    params: { leaf: LEAF, ...POCKET_PARAMS },
    run: (a) => {
      const l = findLeaf(a.leaf)
      const side = asEnum<FaceSide>(a, 'side', ['front', 'back'])
      // size first, so the default placement (fore edge, bottom) is worked out for it
      const w = asNum(a, 'width_mm')
      const h = asNum(a, 'height_mm')
      const open = asEnum<PocketOpen>(a, 'open', ['fore', 'top', 'bottom', 'binding'])
      const glue = asNum(a, 'glue_mm')
      const id = C.addPocket(l.id, { ...(side ? { side } : {}), ...(w ? { widthMm: w } : {}), ...(h ? { heightMm: h } : {}), ...(open ? { open } : {}), ...(glue !== undefined ? { glueMm: glue } : {}) })!
      applyPocket(id, { ...a, side: undefined, width_mm: undefined, height_mm: undefined })
      const f = pocketById(P(), id)!
      return pocketInfo(P(), f.leaf, f.pocket)
    }
  },
  {
    name: 'set_pocket',
    title: 'Edit pocket',
    group: 'Leaf',
    description: 'Change a pocket: size, position, opening edge, glue strip, thumb notch, material, art status; put_disc moves a disc inside it.',
    params: { pocket: POCKET, ...POCKET_PARAMS },
    run: (a) => {
      const f = findPocket(a.pocket)
      applyPocket(f.pocket.id, a)
      const g = pocketById(P(), f.pocket.id)!
      return pocketInfo(P(), g.leaf, g.pocket)
    }
  },
  {
    name: 'delete_pocket',
    title: 'Delete pocket',
    group: 'Leaf',
    description: 'Remove a pocket (its PSD is kept; discs inside stay on the leaf face).',
    params: { pocket: POCKET },
    required: ['pocket'],
    run: (a) => {
      const f = findPocket(a.pocket)
      C.deletePocket(f.pocket.id)
      return { deleted: f.pocket.id }
    }
  },
  {
    name: 'add_pocket_item',
    title: 'Add pocket contents',
    group: 'Add',
    description: 'Something other than a disc that lives in a pocket (insert card, poster folded flat, sticker sheet): size and thickness, checked against the pocket.',
    params: { pocket: POCKET, name: str('Name.'), width_mm: num('Width (120).'), height_mm: num('Height (120).'), thickness_mm: num('Thickness (0.3).') },
    run: (a) => {
      const f = findPocket(a.pocket)
      const id = C.addPocketItem(f.pocket.id, { name: asStr(a, 'name'), widthMm: asNum(a, 'width_mm'), heightMm: asNum(a, 'height_mm'), thicknessMm: asNum(a, 'thickness_mm') })
      return { id }
    }
  },
  {
    name: 'set_pocket_item',
    title: 'Edit pocket contents',
    group: 'Leaf',
    description: 'Change or remove (delete: true) one item in a pocket.',
    params: { pocket: POCKET, item: str('Item id.'), name: str('Name.'), width_mm: num('Width.'), height_mm: num('Height.'), thickness_mm: num('Thickness.'), delete: bool('Remove it.') },
    required: ['item'],
    run: (a) => {
      const f = findPocket(a.pocket)
      const id = asStr(a, 'item')!
      if (!f.pocket.contents.some((c) => c.id === id)) fail(`No item ${id} in ${f.pocket.name}`)
      if (asBool(a, 'delete')) return C.deletePocketItem(f.pocket.id, id)
      const patch: Record<string, unknown> = {}
      if (has(a, 'name')) patch.name = String(a.name)
      for (const [k, f2] of [['width_mm', 'widthMm'], ['height_mm', 'heightMm'], ['thickness_mm', 'thicknessMm']] as const) if (asNum(a, k) !== undefined) patch[f2] = asNum(a, k)
      C.updatePocketItem(f.pocket.id, id, patch)
    }
  },
  {
    name: 'pocket_psd',
    title: 'Pocket PSD',
    group: 'Face',
    description: "Create the PSD template for a pocket sheet's outer face (glue strips and opening marked, same orientation as the face it is glued on) and optionally open it. Saving it updates 2D and 3D.",
    params: { pocket: POCKET, open: bool('Also open it in the editor.'), overwrite: bool('Replace an existing PSD (the user is asked).') },
    run: async (a) => {
      const f = findPocket(a.pocket)
      if (asBool(a, 'open')) {
        await C.openFace(f.pocket.id, 'front')
        return { psd: pocketById(P(), f.pocket.id)?.pocket.face.psd }
      }
      const rel = await C.createPsd(f.pocket.id, 'front', asBool(a, 'overwrite') ?? false)
      return rel ? { psd: rel } : fail('Not created (cancelled)')
    }
  },
  {
    name: 'add_tab',
    title: 'Add tab',
    group: 'Add',
    description:
      'An index tab: the leaf edge is cut back by depth_mm everywhere except the tab, so the tab stands out by depth_mm while the overall size stays the same (and so do PSD sizes). Fore edge: at_mm is the tab centre from the spine centre (+ = down). Top / bottom: at_mm is from the binding edge.',
    params: { leaf: LEAF, edge: oneOf(EDGES, 'Edge. Default fore.'), at_mm: num('Tab centre (see description).'), length_mm: num('Tab length along the edge (24).'), depth_mm: num('How far it stands out (8).'), radius_mm: num('Corner radius (2).'), label: str('Tab text, for reference.') },
    run: (a) => {
      const l = findLeaf(a.leaf)
      const t: Record<string, unknown> = { edge: asEnum<TabEdge>(a, 'edge', EDGES) ?? 'fore' }
      for (const [k, f] of [['at_mm', 'atMm'], ['length_mm', 'lengthMm'], ['depth_mm', 'depthMm'], ['radius_mm', 'radiusMm']] as const) if (asNum(a, k) !== undefined) t[f] = asNum(a, k)
      if (t.edge !== 'fore' && t.atMm === undefined) t.atMm = l.widthMm / 2
      if (has(a, 'label')) t.label = String(a.label)
      return { id: C.addTab(l.id, t) }
    }
  },
  {
    name: 'set_tab',
    title: 'Edit tab',
    group: 'Leaf',
    description: 'Change or remove (delete: true) a tab.',
    params: { tab: str('Tab id.'), edge: oneOf(EDGES, 'Edge.'), at_mm: num('Tab centre.'), length_mm: num('Length.'), depth_mm: num('Depth.'), radius_mm: num('Corner radius.'), label: str('Label.'), delete: bool('Remove it.') },
    required: ['tab'],
    run: (a) => {
      const id = asStr(a, 'tab')!
      if (!P().leaves.some((l) => l.tabs?.some((t) => t.id === id))) fail(`No tab ${id}`)
      if (asBool(a, 'delete')) return C.deleteTab(id)
      const t: Record<string, unknown> = {}
      const e = asEnum<TabEdge>(a, 'edge', EDGES)
      if (e) t.edge = e
      for (const [k, f] of [['at_mm', 'atMm'], ['length_mm', 'lengthMm'], ['depth_mm', 'depthMm'], ['radius_mm', 'radiusMm']] as const) if (asNum(a, k) !== undefined) t[f] = asNum(a, k)
      if (has(a, 'label')) t.label = String(a.label)
      C.updateTab(id, t)
    }
  },
  {
    name: 'stagger_tabs',
    title: 'Stagger index tabs',
    group: 'Add',
    description: 'One tab per leaf over a run of leaves, each stepped along the edge by length + gap so all of them show when the booklet is closed (section dividers).',
    params: {
      from: str('First leaf (id / position / name).'),
      to: str('Last leaf, inclusive.'),
      edge: oneOf(EDGES, 'Edge. Default fore.'),
      length_mm: num('Tab length (22).'),
      depth_mm: num('Tab depth (8).'),
      gap_mm: num('Gap between tabs (2).'),
      start_mm: num('Centre of the first tab (fore: from the spine centre; top / bottom: from the binding edge). Default: near the top / just past the rings.'),
      labels: { type: 'array', items: { type: 'string' }, description: 'Tab labels in order.' },
      replace: bool('Remove existing tabs on that edge of these leaves first.')
    },
    required: ['from', 'to'],
    run: (a) => {
      const p = P()
      const i0 = p.leaves.indexOf(findLeaf(a.from))
      const i1 = p.leaves.indexOf(findLeaf(a.to))
      const run = p.leaves.slice(Math.min(i0, i1), Math.max(i0, i1) + 1)
      const ids = C.staggerTabs(run.map((l) => l.id), asEnum<TabEdge>(a, 'edge', EDGES) ?? 'fore', {
        lengthMm: asNum(a, 'length_mm'),
        depthMm: asNum(a, 'depth_mm'),
        gapMm: asNum(a, 'gap_mm'),
        startMm: asNum(a, 'start_mm'),
        labels: Array.isArray(a.labels) ? (a.labels as unknown[]).map(String) : undefined,
        replace: asBool(a, 'replace')
      })
      return { added: ids.length }
    }
  },
  {
    name: 'add_svg_cut',
    title: 'Add die-cut window from SVG',
    group: 'Add',
    description:
      'Cut every closed shape of an SVG through a leaf (any outline: a keyhole, a silhouette, text converted to paths). Sizes come from the SVG units (unitless = 96 px/in). Placed by its bounding-box centre like a cut-out: x_mm from the binding edge, y_mm from the spine centre. Give path (absolute or project-relative) or svg (the markup); with neither, a file dialog opens.',
    params: {
      leaf: LEAF,
      path: str('SVG file: absolute, or relative to the booklet folder.'),
      svg: str('SVG markup instead of a file.'),
      x_mm: num('Centre x (default: base panel centre).'),
      y_mm: num('Centre y from the spine centre (default: leaf centre).'),
      width_mm: num('Scale the shape to this width.'),
      scale: num('Scale factor (alternative to width_mm).'),
      rotation_deg: num('Rotation, clockwise as seen on the front.'),
      label: str('Name.')
    },
    run: async (a) => {
      const l = findLeaf(a.leaf)
      const r = await C.addSvgShape(l.id, { path: asStr(a, 'path'), text: asStr(a, 'svg') }, { xMm: asNum(a, 'x_mm'), yMm: asNum(a, 'y_mm'), widthMm: asNum(a, 'width_mm'), scale: asNum(a, 'scale'), rotationDeg: asNum(a, 'rotation_deg'), label: asStr(a, 'label') })
      return r ?? { cancelled: true }
    }
  },
  {
    name: 'set_shape',
    title: 'Edit die-cut shape',
    group: 'Leaf',
    description: 'Move, scale, rotate, rename or remove (delete: true) an SVG die-cut window.',
    params: { shape: str('Shape id.'), x_mm: num('Centre x.'), y_mm: num('Centre y.'), scale: num('Scale.'), rotation_deg: num('Rotation.'), label: str('Name.'), delete: bool('Remove it.') },
    required: ['shape'],
    run: (a) => {
      const id = asStr(a, 'shape')!
      if (!P().leaves.some((l) => l.shapes?.some((x) => x.id === id))) fail(`No shape ${id}`)
      if (asBool(a, 'delete')) return C.deleteShape(id)
      const t: Record<string, unknown> = {}
      for (const [k, f] of [['x_mm', 'xMm'], ['y_mm', 'yMm'], ['scale', 'scale'], ['rotation_deg', 'rotationDeg']] as const) if (asNum(a, k) !== undefined) t[f] = asNum(a, k)
      if (has(a, 'label')) t.label = String(a.label)
      C.updateShape(id, t)
    }
  },
  {
    name: 'set_outline',
    title: 'Leaf outline from SVG',
    group: 'Leaf',
    description:
      "Die-cut the whole leaf to the largest closed shape of an SVG (round corners, a silhouette). fit resize (default) sets the leaf's size to the shape, its top-left on the leaf's binding-side top corner; stretch scales the shape to the leaf's current size. Keep the binding edge straight where the ring holes are. clear: back to a rectangle.",
    params: { leaf: LEAF, path: str('SVG file: absolute or project-relative.'), svg: str('SVG markup instead of a file.'), fit: oneOf(['resize', 'stretch'], 'Default resize.'), clear: bool('Remove the outline.') },
    run: async (a) => {
      const l = findLeaf(a.leaf)
      if (asBool(a, 'clear')) return C.clearOutline(l.id)
      const r = await C.setSvgOutline(l.id, { path: asStr(a, 'path'), text: asStr(a, 'svg') }, asEnum(a, 'fit', ['resize', 'stretch'] as const) ?? 'resize')
      return r ?? { cancelled: true }
    }
  },
  {
    name: 'create_psd',
    title: 'Create PSD template',
    group: 'Face',
    description: 'Write the exact-size PSD template for a face (bleed, trim, safe, folds, holes, guides). overwrite asks the user before replacing artwork.',
    params: { leaf: LEAF, side: SIDE, overwrite: bool('Replace an existing PSD with a fresh template (the user is asked to confirm).') },
    run: async (a) => {
      const rel = await C.createPsd(findLeaf(a.leaf).id, sideOf(a), asBool(a, 'overwrite') ?? false)
      return rel ? { psd: rel } : fail('Not created (cancelled)')
    }
  },
  {
    name: 'open_in_editor',
    title: 'Open in editor',
    group: 'Face',
    description: 'Open the face file in its editor (PSD: the configured editor; vector file: VectorCraft; layout document: DesignCraft), creating a PSD template first if the face has no file.',
    params: { leaf: LEAF, side: SIDE },
    run: (a) => C.openFace(findLeaf(a.leaf).id, sideOf(a))
  },
  {
    name: 'reload_preview',
    title: 'Reload preview',
    group: 'Face',
    description: 'Re-read one face PSD and update its preview.',
    params: { leaf: LEAF, side: SIDE },
    run: async (a) => {
      const l = findLeaf(a.leaf)
      const side = sideOf(a)
      if (!l.faces[side].psd) fail('This face has no PSD yet')
      await C.refreshFace(l.id, side)
      const rt = S().runtime[faceKey(l.id, side)]
      if (rt?.error) fail(rt.error)
      return { info: rt?.info }
    }
  },
  {
    name: 'create_vector',
    title: 'New VectorCraft file for face',
    group: 'Face',
    description:
      'Give a face (leaf face, disc label or pocket sheet) a new exact-size VectorCraft file: the artboard is the bleed box, paper and guides on locked _PAPER / _GUIDES layers (left out of the preview). Layers named #cut, #foil, #spotuv, #emboss, #white, #diecut work as in a PSD. Saving it in VectorCraft updates 2D and 3D. A face that uses another file is asked about first; that file is kept.',
    params: { ...FACE_TARGET, open: bool('Also open it in VectorCraft.'), overwrite: bool('Replace an existing VectorCraft file with a fresh template (the user is asked).') },
    run: async (a) => {
      const t = faceTarget(a)
      if (asBool(a, 'open')) {
        await C.openFaceInVectorCraft(t.id, t.side)
        return { file: faceOf(P(), t.id, t.side)?.psd }
      }
      const rel = await C.createVectorFace(t.id, t.side, asBool(a, 'overwrite') ?? false)
      return rel ? { file: rel } : fail('Not created (cancelled)')
    }
  },
  {
    name: 'link_face_file',
    title: 'Use art file for face',
    group: 'Face',
    description:
      'Use an existing art file for a face: a PSD, a vector file (VectorCraft .vectorcraft, Illustrator .ai, SVG, PDF, EPS; page = artboard) or a layout document (DesignCraft .designcraft, IDML, InDesign .indd; page = page). Files outside the faces folder are copied in (an InDesign file is converted to .designcraft). Without path the user picks one.',
    params: { ...FACE_TARGET, path: str('Absolute path, or project-relative (faces/cover.ai). Empty: a file dialog.'), page: int('1-based artboard or page (default 1).', { minimum: 1 }) },
    run: async (a) => {
      const t = faceTarget(a)
      const r = await C.linkFaceFile(t.id, t.side, asStr(a, 'path'), (asNum(a, 'page') ?? 1) - 1)
      if (!r) return { cancelled: true }
      const rt = S().runtime[faceKey(t.id, t.side)]
      if (rt?.error) fail(rt.error)
      return { file: r.path, page: r.page + 1, info: rt?.info }
    }
  },
  {
    name: 'set_face_page',
    title: 'Set artboard / page',
    group: 'Face',
    description: 'Which artboard of a vector file, or page of a layout document, a face shows (1-based).',
    params: { ...FACE_TARGET, page: int('1-based artboard or page.', { minimum: 1 }) },
    required: ['page'],
    run: async (a) => {
      const t = faceTarget(a)
      const f = faceOf(P(), t.id, t.side)
      if (!f?.psd || faceFileKind(f.psd) === 'psd') fail('This face has no vector file or layout document')
      await C.setFacePage(t.id, t.side, asNum(a, 'page')! - 1)
      const rt = S().runtime[faceKey(t.id, t.side)]
      if (rt?.error) fail(rt.error)
      return { file: f.psd, page: (rt?.info?.page ?? 0) + 1, pages: rt?.info?.pages }
    }
  },
  {
    name: 'create_layout',
    title: 'Lay out in DesignCraft',
    group: 'File',
    description:
      'Make one DesignCraft document for the whole booklet, the final-draft view: a page per face in order (leaves front, back; then pockets; then disc labels), each at its own size, with the face guides on a locked non-printing "_Booklet guides" layer, folds as ruler guides, and each face\'s PSD / vector art placed, linked. Faces keep their own files (faces without one stay that way and get a PSD as usual): Photocraft and VectorCraft stay the editors.',
    params: {
      path: str('Project-relative path (default faces/<booklet>-layout.designcraft).'),
      overwrite: bool('Replace an existing document without asking.'),
      open: bool('Also open it in DesignCraft.')
    },
    run: async (a) => {
      const r = await C.createLayoutDoc({ path: asStr(a, 'path'), overwrite: asBool(a, 'overwrite') })
      if (!r) return { cancelled: true }
      if (asBool(a, 'open')) await C.openLayoutInDesignCraft()
      return r
    }
  },
  {
    name: 'place_art_in_layout',
    title: 'Place face art in layout document',
    group: 'File',
    description:
      "Put the art of faces that use their own file (PSD, .ai, .pdf, .svg) onto their pages of the booklet's DesignCraft document, linked (edits in Photocraft show there too), on a locked layer under the others. Those faces keep using their own file. Art already on its page is skipped. Saves the document: it should not have unsaved changes open in DesignCraft.",
    params: { path: str('Project-relative layout document. Default: the one the booklet uses.') },
    run: async (a) => (await C.placeArtInLayout(asStr(a, 'path'))) ?? { cancelled: true }
  },
  {
    name: 'unlink_layout',
    title: 'Edit faces in Photocraft / VectorCraft again',
    group: 'File',
    description:
      "Faces that show a page of the booklet's layout document go back to no art file, so Create PSD & Open (Photocraft) or VectorCraft edits them. The document stays the booklet's final-draft view; re-run place_art_in_layout once they have PSDs. Returns the faces unlinked.",
    params: { path: str('Project-relative layout document. Default: the booklet\'s.') },
    run: async (a) => (await C.unlinkLayoutDoc(asStr(a, 'path'))) ?? { cancelled: true }
  },
  {
    name: 'link_layout',
    title: 'Open layout document as booklet',
    group: 'File',
    description:
      'Use an existing DesignCraft / IDML / InDesign document for the booklet: its pages become the faces in order (leaves front, back; then pockets; then disc labels), from face from_face on. Pages of another size than their face are reported. The files faces used before are kept.',
    params: {
      path: str('Absolute or project-relative path. Empty: a file dialog.'),
      from_face: int('1-based face (in that order) that gets page 1. Default 1.', { minimum: 1 }),
      only_empty: bool('Only link faces that have no art file yet.')
    },
    run: async (a) => {
      const r = await C.linkLayoutDoc(asStr(a, 'path'), { from: (asNum(a, 'from_face') ?? 1) - 1, onlyEmpty: asBool(a, 'only_empty') })
      return r ?? { cancelled: true }
    }
  },
  {
    name: 'craft_status',
    title: 'VectorCraft / DesignCraft status',
    group: 'Query',
    readOnly: true,
    noProject: true,
    description: 'Whether the VectorCraft and DesignCraft command-line tools were found (needed for vector and layout face files), and where.',
    run: () => api.craft.status()
  },
  {
    name: 'reveal_face',
    title: 'Reveal face file',
    group: 'Face',
    description: 'Show the face PSD in the file manager.',
    params: { leaf: LEAF, side: SIDE },
    run: (a) => C.revealFace(findLeaf(a.leaf).id, sideOf(a))
  },

  // ---------------- notes & guides
  {
    name: 'update_note',
    title: 'Edit note',
    group: 'Notes & guides',
    description: 'Change a note\'s text or position, or resolve / reopen it.',
    params: { note: str('Note id (from list_notes).'), text: str('New text.'), resolved: bool('Resolved or open.'), x: num('mm from the left trim.'), y: num('mm from the top trim.') },
    required: ['note'],
    run: (a) => {
      const { leaf, side, note } = findNote(String(a.note))
      const patch: Partial<{ text: string; resolved: boolean; x: number; y: number }> = {}
      if (a.text !== undefined) patch.text = String(a.text ?? '')
      const r = asBool(a, 'resolved')
      if (r !== undefined) patch.resolved = r
      const x = asNum(a, 'x')
      const y = asNum(a, 'y')
      if (x !== undefined) patch.x = x
      if (y !== undefined) patch.y = y
      C.updateNote(leaf.id, side, note.id, patch)
    }
  },
  {
    name: 'delete_note',
    title: 'Delete note',
    group: 'Notes & guides',
    description: 'Remove a note.',
    params: { note: str('Note id.') },
    required: ['note'],
    run: (a) => {
      const { leaf, side, note } = findNote(String(a.note))
      C.deleteNote(leaf.id, side, note.id)
    }
  },
  {
    name: 'delete_guide',
    title: 'Delete guide',
    group: 'Notes & guides',
    description: 'Remove one guide.',
    params: { guide: str('Guide id (from get_leaf).') },
    required: ['guide'],
    run: (a) => {
      const { leaf, side, guide } = findGuide(String(a.guide))
      C.deleteGuide(leaf.id, side, guide.id)
    }
  },
  {
    name: 'mirror_guide',
    title: 'Mirror guide',
    group: 'Notes & guides',
    description: 'Copy a guide to the other side of its leaf, on the same physical spot.',
    params: { guide: str('Guide id.') },
    required: ['guide'],
    run: (a) => {
      const { leaf, side, guide } = findGuide(String(a.guide))
      C.mirrorGuide(leaf.id, side, guide.id)
    }
  },
  {
    name: 'copy_guide_to_all',
    title: 'Copy guide to every page',
    group: 'Notes & guides',
    description: 'Copy a guide to the same side of every leaf (vertical guides keep their distance from the binding edge).',
    params: { guide: str('Guide id.') },
    required: ['guide'],
    run: (a) => {
      const { leaf, side, guide } = findGuide(String(a.guide))
      C.guideToAll(leaf.id, side, guide.id)
    }
  },
  {
    name: 'clear_guides',
    title: 'Clear guides',
    group: 'Notes & guides',
    description: 'Remove guides from one face, or from every face with all = true.',
    params: { leaf: LEAF, side: SIDE, all: bool('Clear every guide in the booklet.') },
    run: (a) => (asBool(a, 'all') ? C.clearAllGuides() : C.clearGuides(findLeaf(a.leaf).id, sideOf(a)))
  },

  // ---------------- material
  {
    name: 'set_cutout',
    title: 'Edit cut-out',
    group: 'Leaf',
    description: 'Move, resize or rename one cut-out (ids from get_leaf / get_booklet).',
    params: { cutout: str('Cut-out id.'), x_mm: num('Centre x from the binding edge.'), y_mm: num('Centre y from the spine centre (+ = down).'), diameter_mm: num('Diameter.'), label: str('Name.') },
    required: ['cutout'],
    run: (a) => {
      const f = C.findCutout(String(a.cutout)) ?? fail(`No cut-out ${a.cutout}`)
      const d = asNum(a, 'diameter_mm')
      if (d !== undefined && d <= 0) fail('diameter_mm must be positive')
      C.updateCutout(f.cut.id, {
        ...(asNum(a, 'x_mm') !== undefined ? { xMm: asNum(a, 'x_mm') } : {}),
        ...(asNum(a, 'y_mm') !== undefined ? { yMm: asNum(a, 'y_mm') } : {}),
        ...(d !== undefined ? { diameterMm: d } : {}),
        ...(has(a, 'label') ? { label: String(a.label) } : {})
      })
      return C.findCutout(f.cut.id)?.cut
    }
  },
  {
    name: 'delete_cutout',
    title: 'Delete cut-out',
    group: 'Leaf',
    description: 'Remove one cut-out by id, or every cut-out on a leaf with leaf + all = true, or every cut-out with this label everywhere with label.',
    params: { cutout: str('Cut-out id.'), leaf: LEAF, all: bool('With leaf: remove all its cut-outs.'), label: str('Remove every cut-out with this label in the booklet.') },
    run: (a) => {
      const p = P()
      let ids: string[] = []
      if (has(a, 'cutout')) ids = [(C.findCutout(String(a.cutout)) ?? fail(`No cut-out ${a.cutout}`)).cut.id]
      else if (has(a, 'label')) ids = p.leaves.flatMap((l) => (l.cutouts ?? []).filter((c) => c.label === a.label).map((c) => c.id))
      else if (asBool(a, 'all')) ids = (findLeaf(a.leaf).cutouts ?? []).map((c) => c.id)
      else fail('Give cutout, label, or leaf + all')
      C.deleteCutouts(ids)
      return { removed: ids.length }
    }
  },
  {
    name: 'update_material',
    title: 'Edit material',
    group: 'Material',
    description: 'Change a material\'s physical or print settings.',
    params: { material: MATERIAL, name: str('New name.'), ...materialParams() },
    required: ['material'],
    run: (a) => {
      const m = findMaterial(a.material)
      applyMaterial(m.id, a)
      return materialInfo(findMaterial(m.id), P())
    }
  },
  {
    name: 'delete_material',
    title: 'Delete material',
    group: 'Material',
    description: 'Remove a material that no leaf uses.',
    params: { material: MATERIAL },
    required: ['material'],
    run: (a) => {
      const m = findMaterial(a.material)
      const used = P().leaves.filter((l) => l.materialId === m.id).length
      if (used) fail(`${m.name} is used by ${used} leaf/leaves. Reassign them first`)
      if (!C.deleteMaterial(m.id)) fail('Cannot delete the last material')
    }
  },

  // ---------------- binding
  {
    name: 'set_binding',
    title: 'Set ring binding',
    group: 'Binding',
    description: 'Ring binding: start from a preset and/or set ring positions (mm from the spine centre, + = down), diameters, hole edge distance, finish.',
    params: {
      preset: str(`Preset: ${RING_PRESETS.map((r) => r.name).join(' | ')}`),
      positions_mm: { type: 'array', items: { type: 'number' }, description: 'Ring centres, mm from the spine centre.' },
      inner_diameter_mm: num('Ring inner diameter.'),
      wire_mm: num('Ring wire thickness.'),
      hole_diameter_mm: num('Punched hole diameter.'),
      hole_edge_mm: num('Binding edge to hole centre.'),
      finish: oneOf(['silver', 'black', 'gold'], 'Ring finish.')
    },
    run: (a) => {
      const preset = asStr(a, 'preset')
      const pr = preset ? RING_PRESETS.find((r) => r.name.toLowerCase().startsWith(preset.toLowerCase())) ?? fail(`Unknown preset "${preset}"`) : null
      const pos = a.positions_mm === undefined ? undefined : Array.isArray(a.positions_mm) ? (a.positions_mm as unknown[]).map(Number) : fail('positions_mm must be an array')
      if (pos?.some((n) => !Number.isFinite(n))) fail('positions_mm must be numbers')
      const f = (k: string) => asNum(a, k)
      const fin = asEnum(a, 'finish', ['silver', 'black', 'gold'] as const)
      C.edit((d) => {
        if (pr) Object.assign(d.binding, structuredClone(pr.binding))
        if (pos) d.binding.positionsMm = pos
        if (f('inner_diameter_mm') !== undefined) d.binding.innerDiameterMm = f('inner_diameter_mm')!
        if (f('wire_mm') !== undefined) d.binding.wireMm = f('wire_mm')!
        if (f('hole_diameter_mm') !== undefined) d.binding.holeDiameterMm = f('hole_diameter_mm')!
        if (f('hole_edge_mm') !== undefined) d.binding.holeEdgeMm = f('hole_edge_mm')!
        if (fin) d.binding.finish = fin
      })
      return P().binding
    }
  },

  // ---------------- moodboard
  {
    name: 'get_moodboard',
    title: 'Get moodboard',
    group: 'Moodboard',
    readOnly: true,
    description:
      'Every moodboard item as TEXT: title, linked pages, tags, palette, the written context (what the image shows), takeaways (with agent detail and status) and comments. ' +
      'Read this instead of viewing images. needsLook = true means the image has no context yet or was replaced since (stale): view it once with view_mood_image, then save what you see with set_mood_context.',
    params: { tag: str('Only items with this tag.'), needs_look: bool('Only images that need describing.'), include_comments: bool('Include comment text (default true).') },
    run: (a) => {
      const p = P()
      const tag = asStr(a, 'tag')?.toLowerCase()
      const nl = asBool(a, 'needs_look')
      const list = (p.moodboard?.items ?? []).filter((it) => (!tag || it.tags.some((t) => t.toLowerCase() === tag)) && (!nl || M.needsLook(it)))
      const all = p.moodboard?.items ?? []
      return {
        digest: M.DIGEST,
        counts: { items: all.length, images: all.filter((i) => i.kind === 'image').length, needsLook: all.filter(M.needsLook).length },
        items: list.map((it) => M.itemSummary(p, it, { comments: asBool(a, 'include_comments') ?? true }))
      }
    }
  },
  {
    name: 'get_page_moodboard',
    title: 'Get page references',
    group: 'Moodboard',
    readOnly: true,
    description: 'The moodboard items linked to one leaf or face (links to the whole leaf count for both sides), as text: context and takeaways to follow when designing that page.',
    params: { leaf: LEAF, side: oneOf(['front', 'back'], 'Face side. Omit for both sides.') },
    run: (a) => {
      const p = P()
      const l = findLeaf(a.leaf)
      const side = asEnum(a, 'side', ['front', 'back'] as const)
      const list = (p.moodboard?.items ?? []).filter((it) => M.linksTo(it, l.id, side))
      return { leaf: l.name, side: side ?? 'both', items: list.map((it) => M.itemSummary(p, it)) }
    }
  },
  {
    name: 'view_mood_image',
    title: 'View mood image',
    group: 'Moodboard',
    readOnly: true,
    description: 'Look at a moodboard image (JPEG, long side up to 1024 px), with its current context. Only needed when needsLook is true or you need a visual detail the context lacks.',
    params: { item: str('Mood item id or exact title.'), full: bool('The original file instead of the 1024 px thumbnail (PNG/JPEG/WebP as stored).') },
    required: ['item'],
    run: async (a) => {
      const it = M.findItem(a.item)
      if (it.kind !== 'image' || !it.file) fail(`${it.title || it.id} is a note, not an image`)
      const rel = asBool(a, 'full') ? it.file : M.thumbPath(it.id, it.hash)
      let res = await fetch(M.moodUrl(S().dir!, rel))
      if (!res.ok && rel !== it.file) res = await fetch(M.moodUrl(S().dir!, it.file))
      if (!res.ok) fail('Image file not found in the project folder')
      const blob = await res.blob()
      const ctx = it.context ? `Current context (${it.context.by}${M.isStale(it) ? ', STALE' : ''}): ${it.context.text}` : 'No context yet: describe it with set_mood_context.'
      return { text: `${it.title} (${it.id}) · ${it.px?.w}×${it.px?.h}\n${ctx}`, image: await blobToBase64(blob), mimeType: blob.type || 'image/jpeg' } satisfies ToolResult
    }
  },
  {
    name: 'set_mood_context',
    title: 'Set image context',
    group: 'Moodboard',
    description:
      'Save what an image shows so it never has to be viewed again: subject, composition, type, colour, texture, materials, print / finishing techniques, mood. ' +
      'Be concrete and reusable (e.g. "two-colour risograph, pink + fluoro yellow, heavy misregistration, condensed grotesk all caps, wide margins"). ' +
      'Replaces the previous context and clears the stale flag. Optionally set title and tags in the same call.',
    params: { item: str('Mood item id or exact title.'), context: str('The description. Empty string clears it.'), title: str('New title.'), tags: { type: 'array', items: { type: 'string' }, description: 'Replace the tags.' } },
    required: ['item', 'context'],
    run: (a) => {
      const it = M.findItem(a.item)
      M.setContext(it.id, String(a.context ?? ''))
      const title = asStr(a, 'title')
      const tags = Array.isArray(a.tags) ? (a.tags as unknown[]).map(String) : undefined
      if (title || tags) M.updateItem(it.id, { ...(title ? { title } : {}), ...(tags ? { tags } : {}) })
      return M.itemSummary(P(), M.findItem(it.id), { comments: false })
    }
  },
  {
    name: 'add_mood_image',
    title: 'Add mood image',
    group: 'Moodboard',
    description: 'Copy an image (absolute path or http(s) URL) into the moodboard. Optionally title it, link it to pages and tag it. Placed in the first free spot unless x / y are given.',
    params: {
      src: str('Absolute file path or http(s) URL of a png / jpg / webp / gif / avif / bmp.'),
      title: str('Title. Default: the file name.'),
      leaf: str('Link to this leaf (id / position / name).'),
      side: oneOf(['front', 'back'], 'Link to one face of that leaf only.'),
      tags: { type: 'array', items: { type: 'string' }, description: 'Tags.' },
      context: str('Context to save right away, if you already know what it shows.'),
      x: num('Board x of the centre.'),
      y: num('Board y of the centre.')
    },
    required: ['src'],
    run: async (a) => {
      const links = has(a, 'leaf') ? [{ leafId: findLeaf(a.leaf).id, ...(has(a, 'side') ? { side: sideOf(a) } : {}) }] : []
      const id = await M.addImageFrom(asStr(a, 'src')!, {
        title: asStr(a, 'title'),
        links,
        tags: Array.isArray(a.tags) ? (a.tags as unknown[]).map(String) : [],
        x: asNum(a, 'x'),
        y: asNum(a, 'y')
      })
      if (has(a, 'context')) M.setContext(id, String(a.context))
      S().set('moodSel', [id])
      return M.itemSummary(P(), M.findItem(id), { comments: false })
    }
  },
  {
    name: 'replace_mood_image',
    title: 'Replace mood image',
    group: 'Moodboard',
    description: 'Swap an item\'s picture (path or URL) and keep its title, links, takeaways and comments. Its context is kept but marked stale until confirmed or rewritten.',
    params: { item: str('Mood item id or exact title.'), src: str('Absolute path or http(s) URL.') },
    required: ['item', 'src'],
    run: async (a) => {
      const it = M.findItem(a.item)
      if (it.kind !== 'image') fail('Notes have no image')
      await M.replaceImage(it.id, asStr(a, 'src')!)
      return M.itemSummary(P(), M.findItem(it.id), { comments: false })
    }
  },
  {
    name: 'add_mood_note',
    title: 'Add board note',
    group: 'Moodboard',
    description: 'A text note on the moodboard (a direction, a quote, a reference without an image). Can be linked to pages and carry takeaways like an image.',
    params: { text: str('Note text.'), title: str('Optional heading.'), leaf: str('Link to this leaf.'), side: oneOf(['front', 'back'], 'Link to one face only.'), x: num('Board x of the centre.'), y: num('Board y of the centre.') },
    required: ['text'],
    run: (a) => {
      const links = has(a, 'leaf') ? [{ leafId: findLeaf(a.leaf).id, ...(has(a, 'side') ? { side: sideOf(a) } : {}) }] : []
      const id = M.addNoteItem(asStr(a, 'text') ?? '', { title: asStr(a, 'title'), links, x: asNum(a, 'x'), y: asNum(a, 'y') })
      return { id }
    }
  },
  {
    name: 'update_mood_item',
    title: 'Edit mood item',
    group: 'Moodboard',
    description: 'Change a mood item\'s title, tags, note text, position or width (images keep their aspect).',
    params: { item: str('Mood item id or exact title.'), title: str('Title.'), text: str('Note text (notes only).'), tags: { type: 'array', items: { type: 'string' }, description: 'Replace the tags.' }, x: num('Board x (left).'), y: num('Board y (top).'), w: num('Width.') },
    required: ['item'],
    run: (a) => {
      const it = M.findItem(a.item)
      const patch: Parameters<typeof M.updateItem>[1] = {}
      if (has(a, 'title')) patch.title = String(a.title)
      if (a.text !== undefined && it.kind === 'note') patch.text = String(a.text ?? '')
      if (Array.isArray(a.tags)) patch.tags = (a.tags as unknown[]).map(String)
      for (const k of ['x', 'y', 'w'] as const) if (asNum(a, k) !== undefined) patch[k] = asNum(a, k)
      M.updateItem(it.id, patch)
      return M.itemSummary(P(), M.findItem(it.id), { comments: false })
    }
  },
  {
    name: 'link_mood',
    title: 'Link to page',
    group: 'Moodboard',
    description: 'Point a mood item at a leaf (both faces) or one face. Linked items show on that page and in get_page_moodboard.',
    params: { item: str('Mood item id or exact title.'), leaf: LEAF, side: oneOf(['front', 'back'], 'One face only. Omit for the whole leaf.') },
    required: ['item'],
    run: (a) => {
      const it = M.findItem(a.item)
      M.link(it.id, findLeaf(a.leaf).id, asEnum(a, 'side', ['front', 'back'] as const))
      return M.itemSummary(P(), M.findItem(it.id), { comments: false }).links
    }
  },
  {
    name: 'unlink_mood',
    title: 'Unlink from page',
    group: 'Moodboard',
    description: 'Remove a mood item\'s link to a leaf / face, or all its links when leaf is omitted.',
    params: { item: str('Mood item id or exact title.'), leaf: str('Leaf (id / position / name). Omit to remove every link.'), side: oneOf(['front', 'back'], 'Only this face\'s link.') },
    required: ['item'],
    run: (a) => {
      const it = M.findItem(a.item)
      M.unlink(it.id, has(a, 'leaf') ? findLeaf(a.leaf).id : undefined, asEnum(a, 'side', ['front', 'back'] as const))
    }
  },
  {
    name: 'add_takeaway',
    title: 'Add takeaway',
    group: 'Moodboard',
    description: 'Add a takeaway to a mood item: a design direction to carry into the booklet. text = the short point; detail = how it applies here (pages, materials, type, colour, print technique).',
    params: { item: str('Mood item id or exact title.'), text: str('The takeaway, one line.'), detail: str('Expansion: concrete guidance for this booklet.') },
    required: ['item', 'text'],
    run: (a) => ({ id: M.addEntry(M.findItem(a.item).id, 'takeaway', asStr(a, 'text')!, asStr(a, 'detail')) })
  },
  {
    name: 'add_mood_comment',
    title: 'Add comment',
    group: 'Moodboard',
    description: 'Add a comment (discussion, question, feedback) to a mood item.',
    params: { item: str('Mood item id or exact title.'), text: str('Comment.') },
    required: ['item', 'text'],
    run: (a) => ({ id: M.addEntry(M.findItem(a.item).id, 'comment', asStr(a, 'text')!) })
  },
  {
    name: 'update_mood_entry',
    title: 'Edit takeaway / comment',
    group: 'Moodboard',
    description: 'Refine a takeaway or comment as the design develops: reword it, expand its detail, or set status (open = still to do, applied = done in the design, dropped = no longer wanted).',
    params: { entry: str('Takeaway or comment id.'), text: str('New text.'), detail: str('New detail (replaces it).'), status: oneOf(['open', 'applied', 'dropped'], 'Takeaway status.') },
    required: ['entry'],
    run: (a) => {
      const id = String(a.entry)
      M.updateEntry(id, { text: asStr(a, 'text'), detail: a.detail === undefined ? undefined : String(a.detail ?? ''), status: asEnum(a, 'status', ['open', 'applied', 'dropped'] as const) })
      return M.findEntry(id).entry
    }
  },
  {
    name: 'delete_mood_entry',
    title: 'Delete takeaway / comment',
    group: 'Moodboard',
    description: 'Remove a takeaway or comment.',
    params: { entry: str('Takeaway or comment id.') },
    required: ['entry'],
    run: (a) => M.deleteEntry(String(a.entry))
  },
  {
    name: 'delete_mood_item',
    title: 'Delete mood item',
    group: 'Moodboard',
    description: 'Remove an item from the moodboard (its image file stays in moodboard/; undo brings it back).',
    params: { item: str('Mood item id or exact title.') },
    required: ['item'],
    run: (a) => M.deleteItems([M.findItem(a.item).id])
  },
  {
    name: 'import_mood_inbox',
    title: 'Import from browser',
    group: 'Moodboard',
    description:
      'Import images waiting in the browser inbox (sent with the Pinterest → Booklet extension). This normally happens on its own as they arrive; ' +
      'run it if some were sent while no booklet was open. Images already on the board are skipped.',
    params: {},
    run: async () => {
      const r = await M.drainInbox()
      return { ...r, items: S().moodSel.map((id) => M.itemSummary(P(), M.findItem(id), { comments: false })) }
    }
  },
  {
    name: 'focus_mood_item',
    title: 'Show mood item',
    group: 'Moodboard',
    description: 'Switch to the moodboard and select + frame an item, so the user sees what you are talking about.',
    params: { item: str('Mood item id or exact title.') },
    required: ['item'],
    run: (a) => {
      const it = M.findItem(a.item)
      S().set('view', 'board')
      S().set('moodSel', [it.id])
      S().set('tab', 'item')
      S().set('moodCamera', { n: S().moodCamera.n + 1, kind: 'item', id: it.id })
    }
  },

  // ---------------- view
  {
    name: 'set_view',
    title: 'Set view',
    group: 'View',
    noProject: true,
    description: 'Show the 2D layout, the 3D preview, both side by side, or the moodboard.',
    params: { mode: oneOf(['2d', '3d', 'split', 'board'], 'View mode. board = the moodboard canvas.') },
    required: ['mode'],
    run: (a) => S().set('view', asEnum<View>(a, 'mode', ['2d', '3d', 'split', 'board'])!)
  },
  {
    name: 'set_layout',
    title: 'Set 2D layout',
    group: 'View',
    description: '2D layout: spreads (reading order), leaves (front | back per row) or free (artboards). arrange: grid / row / column for spreads and leaves.',
    params: { layout: oneOf(['spreads', 'leaves', 'free'], 'Layout.'), arrange: oneOf(['grid', 'row', 'column'], 'Flow of the automatic layouts.') },
    run: (a) => {
      const l = asEnum<Layout2D>(a, 'layout', ['spreads', 'leaves', 'free'])
      const ar = asEnum(a, 'arrange', ['grid', 'row', 'column'] as const)
      if (l) C.setLayout2d(l)
      if (ar) C.setArrange(ar)
    }
  },
  {
    name: 'tidy_layout',
    title: 'Tidy free layout',
    group: 'View',
    description: 'Replace the free-layout positions with an automatic arrangement (undoable).',
    params: { from: oneOf(['spreads', 'leaves'], 'Arrangement to copy.'), arrange: oneOf(['grid', 'row', 'column'], 'Flow.') },
    run: (a) => C.arrangeFree(asEnum(a, 'from', ['spreads', 'leaves'] as const) ?? 'spreads', asEnum(a, 'arrange', ['grid', 'row', 'column'] as const))
  },
  {
    name: 'set_overlays',
    title: 'Set overlays',
    group: 'View',
    noProject: true,
    description: `Show or hide 2D marks. preset: proof | production | all. Then any of ${OVERLAY_KEYS.join(', ')} as true/false (extras is the master switch).`,
    params: {
      preset: oneOf(['proof', 'production', 'all'], 'Apply a preset first.'),
      ...Object.fromEntries(OVERLAY_KEYS.map((k) => [k, bool(k === 'extras' ? 'Master switch for all marks.' : `Show ${k}.`)]))
    },
    run: (a) => {
      const pre = asEnum(a, 'preset', ['proof', 'production', 'all'] as const)
      if (pre) V().preset(pre)
      const o = { ...V().overlays }
      for (const k of OVERLAY_KEYS) {
        const v = asBool(a, k)
        if (v !== undefined) o[k as keyof Overlays] = v
      }
      V().set('overlays', o)
      return o
    }
  },
  {
    name: 'set_tool',
    title: 'Set 2D tool',
    group: 'View',
    noProject: true,
    description: 'Active 2D tool.',
    params: { tool: oneOf(['select', 'hand', 'measure', 'note'], 'Tool.') },
    required: ['tool'],
    run: (a) => V().set('tool', asEnum<Tool>(a, 'tool', ['select', 'hand', 'measure', 'note'])!)
  },
  {
    name: 'set_view_options',
    title: 'Set view options',
    group: 'View',
    noProject: true,
    description: 'Ruler / readout units, snapping, guide lock and the screen PPI used for real-size zoom.',
    params: { units: oneOf(['mm', 'cm', 'in', 'px'], 'Units.'), snap: bool('Snapping.'), lock_guides: bool('Lock guides.'), screen_ppi: num('Physical pixels per inch of this screen.') },
    run: (a) => {
      const u = asEnum<Units>(a, 'units', ['mm', 'cm', 'in', 'px'])
      const sn = asBool(a, 'snap')
      const lg = asBool(a, 'lock_guides')
      const ppi = asNum(a, 'screen_ppi')
      if (u) V().set('units', u)
      if (sn !== undefined) V().set('snap', sn)
      if (lg !== undefined) V().set('lockGuides', lg)
      if (ppi !== undefined) V().set('screenPpi', Math.max(30, Math.min(800, ppi)))
    }
  },
  {
    name: 'camera_3d',
    title: 'Aim 3D camera',
    group: 'View',
    description:
      'Aim the 3D camera (switch to 3d or split first). World mm: x right (fore edge of right-hand pages), y up from the table, z toward the viewer along the spine (z 0 = spine centre). Leaves lie around y 0..10, spine at x 0.',
    params: {
      position: { type: 'array', items: { type: 'number' }, minItems: 3, maxItems: 3, description: 'Camera position [x, y, z] mm.' },
      target: { type: 'array', items: { type: 'number' }, minItems: 3, maxItems: 3, description: 'Look-at point [x, y, z] mm. Default [0, 0, 0].' }
    },
    required: ['position'],
    run: (a) => {
      const v = (k: string) => {
        const x = a[k]
        if (!Array.isArray(x) || x.length !== 3 || !x.every((n) => typeof n === 'number' && Number.isFinite(n))) fail(`${k} must be [x, y, z]`)
        return x as [number, number, number]
      }
      const cam = (window as unknown as { __booklet3d?: { look(p: number[], t: number[]): void } }).__booklet3d
      if (!cam || (S().view !== '3d' && S().view !== 'split')) fail('The 3D view is not showing. set_view mode 3d first')
      cam.look(v('position'), has(a, 'target') ? v('target') : [0, 0, 0])
      return { ok: true }
    }
  },
  {
    name: 'frame',
    title: 'Frame / zoom 2D',
    group: 'View',
    description: '2D camera: all (fit everything), selection, real_size, zoom_in, zoom_out.',
    params: { target: oneOf(['all', 'selection', 'real_size', 'zoom_in', 'zoom_out'], 'Default all.') },
    run: (a) => {
      const t = asEnum(a, 'target', ['all', 'selection', 'real_size', 'zoom_in', 'zoom_out'] as const) ?? 'all'
      S().cameraCmd(({ all: 'fit', selection: 'selection', real_size: 'real', zoom_in: 'in', zoom_out: 'out' } as const)[t])
    }
  },
  {
    name: 'flip_to',
    title: 'Turn 3D page',
    group: 'View',
    description: 'Turn the 3D booklet so this leaf is open on the right (or give page = number of leaves turned, 0 = closed).',
    params: { leaf: LEAF, page: int('Leaves turned (0 = front cover closed).') },
    run: (a) => {
      const pg = asNum(a, 'page')
      C.flipTo(pg ?? P().leaves.indexOf(findLeaf(a.leaf)))
      return { page: S().flip }
    }
  },
  {
    name: 'unfold',
    title: 'Unfold in 3D',
    group: 'View',
    description: 'Open or close a foldout leaf in the 3D preview.',
    params: { leaf: LEAF, open: bool('true = unfolded. Default: toggle.') },
    run: (a) => {
      const l = findLeaf(a.leaf)
      const want = asBool(a, 'open')
      if (want === undefined || want !== !!S().unfold[l.id]) C.toggleUnfold(l.id)
      return { open: !!S().unfold[l.id] }
    }
  },
  {
    name: 'set_3d',
    title: '3D view mode',
    group: 'View',
    description: `3D preview: lighting preset (${Object.keys(LIGHTS).join(', ')}), exploded (leaves spread apart in a tower, front up), xray (every sheet see-through with edges drawn, to read layering such as vellum overlays). View state only.`,
    params: { lighting: oneOf(Object.keys(LIGHTS), 'Lighting preset.'), exploded: bool('Exploded view on / off.'), xray: bool('X-ray on / off.') },
    run: (a) => {
      const l = asEnum<Light3D>(a, 'lighting', Object.keys(LIGHTS) as Light3D[])
      if (l) C.setLight3d(l)
      const e = asBool(a, 'exploded')
      if (e !== undefined) S().set('explode', e)
      const x = asBool(a, 'xray')
      if (x !== undefined) S().set('xray', x)
      return { lighting: S().light3d, exploded: S().explode, xray: S().xray }
    }
  },
  {
    name: 'show_inspector',
    title: 'Show inspector tab',
    group: 'View',
    description: 'Switch the right-hand inspector tab.',
    params: { tab: oneOf(['item', 'material', 'binding', 'project', 'checks', 'versions', 'team'], 'Tab.') },
    required: ['tab'],
    run: (a) => S().set('tab', asEnum<InspectorTab>(a, 'tab', ['item', 'material', 'binding', 'project', 'checks', 'versions', 'team'])!)
  },

  // ---------------- versions
  {
    name: 'version_status',
    title: 'Version status',
    group: 'Versions',
    readOnly: true,
    description: 'The current variation, every variation (author, head, where it started), and unsaved changes in the folder since the last saved version.',
    run: async () => {
      const st = await api.versions.status(S().dir!)
      return { ...st, changed: st.changed.length > 60 ? [...st.changed.slice(0, 60), { more: st.changed.length - 60 }] : st.changed }
    }
  },
  {
    name: 'list_versions',
    title: 'List versions',
    group: 'Versions',
    readOnly: true,
    description: 'Saved versions, newest first: of one variation (default the current one) or all of them.',
    params: { variation: str('Variation name. Default: the current one.'), all: bool('Every variation.'), limit: int('Most to return (default 40).') },
    run: async (a) => {
      const st = await api.versions.status(S().dir!)
      const names = asBool(a, 'all') ? undefined : [asStr(a, 'variation') ?? st.current]
      const log = await api.versions.log(S().dir!, names)
      return log.slice(0, asNum(a, 'limit') ?? 40).map((c) => ({ id: c.id, message: c.message, author: c.author, variation: c.branch, time: new Date(c.time).toISOString() }))
    }
  },
  {
    name: 'save_version',
    title: 'Save version',
    group: 'Versions',
    description: 'Save a version of the whole booklet (booklet.json, PSDs, moodboard) on the current variation, with a message. Returns null when nothing changed.',
    params: { message: str('What changed.') },
    required: ['message'],
    run: async (a) => Vn.saveVersion(asStr(a, 'message') ?? 'Saved')
  },
  {
    name: 'new_variation',
    title: 'New variation',
    group: 'Versions',
    description: 'Start a variation (a branch) and switch to it: from the current version, or from an older version id. Unsaved changes are saved first. Name it after who and what, e.g. "alex: darker part II".',
    params: { name: str('Variation name.'), from: str('Version id to start from (default: now).'), note: str('What this variation explores.') },
    required: ['name'],
    run: async (a) => Vn.newVariation(asStr(a, 'name')!, asStr(a, 'note'), asStr(a, 'from'))
  },
  {
    name: 'switch_variation',
    title: 'Switch variation',
    group: 'Versions',
    description: 'Switch the folder to another variation (its latest version). Unsaved changes are saved as a version first.',
    params: { name: str('Variation name.') },
    required: ['name'],
    run: async (a) => (await Vn.switchVariation(asStr(a, 'name')!), await Vn.refresh(), { current: Vn.useVersions.getState().status?.current })
  },
  {
    name: 'restore_version',
    title: 'Restore version',
    group: 'Versions',
    description: "Bring an older version's booklet and PSDs back onto the current variation. Saved as a new version, so nothing is lost.",
    params: { id: str('Version id (list_versions).') },
    required: ['id'],
    run: async (a) => {
      const id = asStr(a, 'id')!
      const log = await api.versions.log(S().dir!)
      const c = log.find((x) => x.id === id || x.id.startsWith(id)) ?? fail(`No version ${id}`)
      await Vn.restoreVersion(c)
    }
  },
  {
    name: 'compare_versions',
    title: 'Compare versions',
    group: 'Versions',
    readOnly: true,
    description:
      'What b has that a does not: pages whose art or status differs, and structural changes (leaves added / removed / resized / material, discs, pockets, materials, binding, order). a / b: "now" (the folder), a variation name, or a version id. Set show to open the Compare window too.',
    params: { a: str('Default "now".'), b: str('Variation name or version id.'), show: bool('Open the Compare window.') },
    required: ['b'],
    run: async (a) => {
      const ra = asStr(a, 'a') ?? 'now'
      const rb = asStr(a, 'b')!
      const key = (r: string) => (r === 'now' ? 'work' : r)
      const [A, B] = await Promise.all([Vn.loadSide(key(ra)), Vn.loadSide(key(rb))])
      const d = Vn.diff(A, B)
      if (asBool(a, 'show')) {
        const { openCompare } = await import('../ui/VersionsPanel')
        openCompare(key(ra), key(rb))
      }
      return { a: A.label, b: B.label, pages: d.faces.map((f) => ({ id: f.leafId, side: f.side, label: f.label, art: f.a === f.b ? 'same' : !f.a ? 'added' : !f.b ? 'removed' : 'changed', status: f.status })), changes: d.items }
    }
  },
  {
    name: 'take_from',
    title: 'Take from a variation',
    group: 'Versions',
    description:
      'Take part of another variation / version into the booklet as it is now: a page (face art + status + notes), a whole leaf, a disc, a material, the binding or the page order. Unsaved changes are saved as a version first. ids come from compare_versions.',
    params: {
      from: str('Variation name or version id.'),
      kind: oneOf(['face', 'leaf', 'disc', 'material', 'binding', 'order', 'pocket'], 'What to take.'),
      id: str('Leaf / disc / pocket / material id (face: the leaf, disc or pocket id).'),
      side: oneOf(['front', 'back'], 'For a face of a leaf.')
    },
    required: ['from', 'kind'],
    run: async (a) => {
      const from = await Vn.loadSide(asStr(a, 'from')!)
      const kind = asEnum(a, 'kind', ['face', 'leaf', 'disc', 'material', 'binding', 'order', 'pocket'] as const)!
      const id = asStr(a, 'id') ?? (kind === 'binding' || kind === 'order' ? kind : fail('id missing'))
      const what = kind === 'face' ? { kind, id, side: asEnum<FaceSide>(a, 'side', ['front', 'back']) ?? 'front' } : kind === 'pocket' ? { kind: 'face' as const, id, side: 'front' as FaceSide } : { kind, id }
      return { took: await Vn.pick(from, what) }
    }
  },
  {
    name: 'send_pack',
    title: 'Send variation pack',
    group: 'Versions',
    description:
      'Write a .bkpack file to send to the team: the new versions of the given variations (default: the current one) and the PSDs they use. full: every variation and all of the history, for someone who does not have the booklet yet. path: where to write it (default: a save dialog).',
    params: { variations: { type: 'array', items: { type: 'string' }, description: 'Variation names.' }, full: bool('Whole booklet.'), path: str('Output file (.bkpack).') },
    run: async (a) => {
      const st = await api.versions.status(S().dir!)
      const full = asBool(a, 'full') ?? false
      const names = Array.isArray(a.variations) ? (a.variations as unknown[]).map(String) : full ? st.branches.map((b) => b.name) : [st.current]
      return (await Vn.exportPack(names, full, asStr(a, 'path'))) ?? { cancelled: true }
    }
  },
  {
    name: 'import_pack',
    title: 'Import pack',
    group: 'Versions',
    description: "Bring a teammate's .bkpack into this booklet: their variations appear in the Versions tab (nothing in the folder changes until you switch or take from them).",
    params: { path: str('The .bkpack file (default: a file dialog).') },
    run: async (a) => (await Vn.importPack(asStr(a, 'path'))) ?? { cancelled: true }
  },
  {
    name: 'open_pack',
    title: 'Open booklet from pack',
    group: 'File',
    noProject: true,
    description: 'Start from a full .bkpack someone sent: makes a new booklet folder (in parent_dir, default: a folder dialog) and opens it.',
    params: { path: str('The .bkpack file.'), parent_dir: str('Folder to create the booklet in.') },
    run: async (a) => ({ dir: (await Vn.openPack(asStr(a, 'path'), asStr(a, 'parent_dir'))) ?? null })
  },

  // ---------------- team (live session)
  {
    name: 'session_status',
    title: 'Live session status',
    group: 'Team',
    readOnly: true,
    noProject: true,
    description: 'The live session: state, role, code, direct addresses, who is here and where, and files people saved that you have not pulled.',
    run: () => {
      const { status, presence, log } = T.useCollab.getState()
      return {
        state: status.state,
        role: status.role,
        code: status.code,
        addresses: status.addresses,
        me: status.me?.name,
        peers: status.peers.map((p) => ({ name: p.name, host: !!p.host, at: presence[p.id] ?? null })),
        to_pull: T.pullable(log).map((l) => ({ path: l.file!.path, by: l.file!.by, deleted: l.file!.hash === null, size: l.file!.size })),
        conflicts: T.conflicts(log).map((l) => ({ path: l.file!.path, by: l.file!.by, why: l.error ?? conflictText(l.file!.why) })),
        message: status.message,
        firewall: status.hint
      }
    }
  },
  {
    name: 'start_session',
    title: 'Start live session',
    group: 'Team',
    description: 'Host a live session for the open booklet. Returns the code to give to teammates. Notes, moodboard, page order and settings sync live; saved files are announced for each person to pull.',
    params: { direct: bool('Also accept direct connections on a port (same network / Tailscale). Default true.'), port: int('Port for direct connections (default 47800).') },
    run: async (a) => {
      const st = await T.start({ direct: asBool(a, 'direct') ?? true, port: asNum(a, 'port') })
      S().set('tab', 'team')
      return { code: st.code, addresses: st.addresses }
    }
  },
  {
    name: 'join_session',
    title: 'Join live session',
    group: 'Team',
    noProject: true,
    description: "Join a teammate's live session by code (or at a direct address). With a booklet open it must be the same booklet; with none open the booklet folder is made in parent_dir (default: a folder dialog).",
    params: { code: str('Session code.'), address: str('Direct address "ip[:port]" (optional).'), parent_dir: str('Folder to create the booklet in when none is open.') },
    required: ['code'],
    run: async (a) => {
      const dir = await T.join(asStr(a, 'code')!, asStr(a, 'address'), asStr(a, 'parent_dir'))
      if (dir) S().set('tab', 'team')
      return { dir }
    }
  },
  {
    name: 'leave_session',
    title: 'Leave live session',
    group: 'Team',
    noProject: true,
    description: 'Leave the live session (the host ends it for everyone). Your booklet stays as it is.',
    run: () => T.leave()
  },
  {
    name: 'pull_file',
    title: 'Pull file',
    group: 'Team',
    description:
      "Get a teammate's saved version of a file from the activity log (your copy is kept in .booklet/replaced/). Give path, or all = true for every safe update. A file both of you changed is a conflict: pulling it fails until you choose resolve = theirs (replace yours) or mine (keep yours, offer it to everyone; theirs is saved to .booklet/conflicts/). Ask the user before choosing.",
    params: {
      path: str('Project-relative path, e.g. faces/03-front.psd.'),
      all: bool('Pull every safe update (conflicts are skipped and counted).'),
      resolve: oneOf(['theirs', 'mine'], 'For a conflict: whose copy wins.')
    },
    run: async (a) => {
      if (asBool(a, 'all')) return T.pullAll()
      const path = asStr(a, 'path') ?? fail('Give path or all')
      const resolve = asStr(a, 'resolve') as 'theirs' | 'mine' | undefined
      const e = [...T.pullable(), ...T.conflicts()].find((l) => l.file!.path === path) ?? fail(`Nothing to pull for ${path}`)
      await T.pull(e.id, resolve ?? 'safe')
      return resolve === 'mine' ? { kept: path } : { pulled: path }
    }
  }
]

function materialParams(): Record<string, Schema> {
  return {
    kind: oneOf(['paper', 'board', 'vellum', 'sticker', 'plastic', 'metal'], 'Material family (affects 3D rendering).'),
    gsm: num('Grammage.'),
    thickness_mm: num('Sheet thickness (drives ring capacity and 3D stacking).'),
    color: str('Paper colour, hex like #f1efe9.'),
    roughness: num('0 glossy … 1 matte.'),
    metalness: num('0 … 1.'),
    opacity: num('1 opaque, lower = translucent (vellum, PVC).'),
    frost: num('Translucent stock only: 0 clear (print on the other side reads sharp) … 1 milky vellum (it reads soft and pale).'),
    clearcoat: num('0 … 1 gloss layer.'),
    dpi: int('Print resolution for PSD templates.'),
    bleed_mm: num('Bleed.'),
    safe_mm: num('Safe margin.'),
    white_ink: bool('Needs white ink.'),
    profile: str('Colour profile, e.g. FOGRA39.'),
    print_notes: str('Notes for the printer.')
  }
}
function applyMaterial(id: string, a: Args) {
  const n = (k: string) => asNum(a, k)
  const unit = (k: string) => {
    const v = n(k)
    if (v !== undefined && (v < 0 || v > 1)) fail(`${k} must be between 0 and 1`)
    return v
  }
  const kind = asEnum<MaterialKind>(a, 'kind', ['paper', 'board', 'vellum', 'sticker', 'plastic', 'metal'])
  const color = asStr(a, 'color')
  if (color && !/^#[0-9a-f]{6}$/i.test(color)) fail('color must be #rrggbb')
  const vals = { roughness: unit('roughness'), metalness: unit('metalness'), opacity: unit('opacity'), clearcoat: unit('clearcoat'), frost: unit('frost') }
  C.edit((d) => {
    const m = d.materials.find((x) => x.id === id)
    if (!m) return
    if (has(a, 'name')) m.name = String(a.name)
    if (kind) m.kind = kind
    if (color) m.color = color.toLowerCase()
    if (n('gsm') !== undefined) m.gsm = n('gsm')!
    if (n('thickness_mm') !== undefined) m.thicknessMm = n('thickness_mm')!
    for (const [k, v] of Object.entries(vals)) if (v !== undefined) (m as unknown as Record<string, number>)[k] = v
    if (n('dpi') !== undefined) m.print.dpi = n('dpi')!
    if (n('bleed_mm') !== undefined) m.print.bleedMm = n('bleed_mm')!
    if (n('safe_mm') !== undefined) m.print.safeMm = n('safe_mm')!
    const wi = asBool(a, 'white_ink')
    if (wi !== undefined) m.print.whiteInk = wi
    if (has(a, 'profile')) m.print.profile = String(a.profile)
    if (a.print_notes !== undefined) m.print.notes = String(a.print_notes ?? '')
  })
}

// ---------------------------------------------------------------- running
const byName = new Map(CMDS.map((c) => [c.name, c]))
export const commands = (): readonly Command[] => CMDS
export const command = (name: string) => byName.get(name)

async function exec(cmd: Command, args: Args, strict = false) {
  args ??= {}
  const missing = (cmd.required ?? []).filter((k) => !has(args, k))
  if (missing.length) fail(`${cmd.name}: missing ${missing.join(', ')}`)
  // agents: a misspelt parameter is an error, not silently ignored
  const unknown = strict ? Object.keys(args).filter((k) => !(k in (cmd.params ?? {}))) : []
  if (unknown.length) fail(`${cmd.name}: unknown parameter ${unknown.join(', ')}. Parameters: ${Object.keys(cmd.params ?? {}).join(', ') || 'none'}`)
  if (!cmd.noProject) P()
  return cmd.run(args)
}

/** Run a command from the UI. Errors become a toast; returns the result or undefined. */
export function run(name: string, args: Args = {}): Promise<unknown> {
  const cmd = byName.get(name)
  if (!cmd) {
    S().toast(`Unknown command ${name}`, 'error')
    return Promise.resolve(undefined)
  }
  return Promise.resolve()
    .then(() => exec(cmd, args))
    .catch((err) => {
      S().toast(err instanceof Error ? err.message : String(err), 'error')
      return undefined
    })
}

/** Run a command for an MCP client and shape the result. */
export async function runForMcp(name: string, args: Args): Promise<ToolResult> {
  const cmd = byName.get(name)
  if (!cmd) return { text: `Unknown tool ${name}`, isError: true }
  const r = await M.asAgent(() => exec(cmd, args, true))
  if (r && typeof r === 'object' && ('image' in r || 'text' in r) && Object.keys(r).every((k) => ['image', 'mimeType', 'text', 'json', 'isError'].includes(k)))
    return r as ToolResult
  return r === undefined ? { text: 'ok' } : { json: r }
}

/** Tool specs for MCP (JSON Schema per command). */
export function toolSpecs(): ToolSpec[] {
  return CMDS.map((c) => ({
    name: c.name,
    title: c.title,
    group: c.group,
    description: c.description,
    readOnly: c.readOnly,
    inputSchema: { type: 'object', properties: c.params ?? {}, ...(c.required?.length ? { required: c.required } : {}) }
  }))
}
