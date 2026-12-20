import type { Disc, Face, FaceSide, Leaf, Material, Pocket, Project, Pt, RingBinding, Tab } from '@shared/types'
import { DISC_THICKNESS_MM } from '@shared/defaults'

export const faceKey = (leafId: string, side: FaceSide) => `${leafId}-${side}`
export const SIDES: FaceSide[] = ['front', 'back']

export const unfoldedWidth = (leaf: Leaf) => leaf.widthMm + leaf.extraPanels.reduce((s, p) => s + p.widthMm, 0)

/** Panel widths, base panel first. */
export const panelWidths = (leaf: Leaf) => [leaf.widthMm, ...leaf.extraPanels.map((p) => p.widthMm)]

/** x of each fold measured from the binding edge (unfolded). */
export function foldXs(leaf: Leaf): { x: number; dir: 'front' | 'back' }[] {
  let x = leaf.widthMm
  return leaf.extraPanels.map((p) => {
    const r = { x, dir: p.fold }
    x += p.widthMm
    return r
  })
}

export interface Hole {
  x: number // from binding edge
  y: number // from leaf top
  r: number
  outside: boolean
}

/** Holes in leaf coordinates (front orientation: binding edge at x=0). */
export function leafHoles(leaf: Leaf, b: RingBinding): Hole[] {
  if (!leaf.punched) return []
  const r = b.holeDiameterMm / 2
  return b.positionsMm.map((p) => {
    const y = leaf.heightMm / 2 + p - leaf.offsetYMm
    const x = b.holeEdgeMm
    const outside = y - r < 0.5 || y + r > leaf.heightMm - 0.5 || x + r > leaf.widthMm || !circleInLeaf(leaf, x, y, r + 0.5)
    return { x, y, r, outside }
  })
}

/** Mirror an x coordinate (from binding edge) into face-viewer coordinates. */
export const faceX = (leaf: Leaf, side: FaceSide, x: number) => (side === 'front' ? x : unfoldedWidth(leaf) - x)

export function faceHoles(leaf: Leaf, side: FaceSide, b: RingBinding) {
  return leafHoles(leaf, b).map((h) => ({ ...h, x: faceX(leaf, side, h.x) }))
}

export interface Cut extends Hole {
  id: string
  /** Panel the centre falls on (0 = base panel) and x within that panel. */
  panel: number
  panelX: number
  diameter: number
  label?: string
}

/** Cut-outs in leaf coordinates (front orientation, y from the leaf top). */
export function leafCuts(leaf: Leaf): Cut[] {
  const widths = panelWidths(leaf)
  const W = unfoldedWidth(leaf)
  return (leaf.cutouts ?? []).map((c) => {
    const r = c.diameterMm / 2
    const x = c.xMm
    const y = leaf.heightMm / 2 + c.yMm - leaf.offsetYMm
    let panel = 0
    let x0 = 0
    while (panel < widths.length - 1 && x > x0 + widths[panel]) x0 += widths[panel++]
    const outside = x - r < 0 || x + r > W || y - r < 0 || y + r > leaf.heightMm || !circleInLeaf(leaf, x, y, r)
    return { id: c.id, x, y, r, outside, panel, panelX: x - x0, diameter: c.diameterMm, label: c.label }
  })
}

export function faceCuts(leaf: Leaf, side: FaceSide) {
  return leafCuts(leaf).map((h) => ({ ...h, x: faceX(leaf, side, h.x) }))
}

/** Folds in face-viewer coordinates. kind: valley (dashed) or mountain (dash-dot) as seen on this face. */
export function faceFolds(leaf: Leaf, side: FaceSide) {
  return foldXs(leaf).map((f) => ({
    x: faceX(leaf, side, f.x),
    kind: (f.dir === 'front') === (side === 'front') ? ('valley' as const) : ('mountain' as const)
  }))
}

export const materialOf = (p: Project, leaf: Leaf): Material =>
  p.materials.find((m) => m.id === leaf.materialId) ?? p.materials[0]

export const slug = (s: string) =>
  s
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '')
    .slice(0, 24) || 'leaf'

export const defaultPsdPath = (leaf: Leaf, side: FaceSide) => `faces/${slug(leaf.name)}-${leaf.id.slice(0, 4)}-${side}.psd`
export const sidecarPng = (psd: string) => psd.replace(/\.ps[db]$/i, '.png')

/** Short label like "03F". */
export const faceLabel = (p: Project, leafId: string, side: FaceSide) => {
  const i = p.leaves.findIndex((l) => l.id === leafId)
  return `${String(i + 1).padStart(2, '0')}${side === 'front' ? 'F' : 'B'}`
}

/** Reading-order page number (1-based) of a face. */
export const pageNumber = (p: Project, leafId: string, side: FaceSide) =>
  p.leaves.findIndex((l) => l.id === leafId) * 2 + (side === 'front' ? 1 : 2)

/** Everything on the rings: leaves (folded panels count once each), discs and pockets with their contents. */
export const stackThickness = (p: Project) =>
  p.leaves.reduce((s, l) => s + materialOf(p, l).thicknessMm * (1 + l.extraPanels.length) + extrasThickness(p, l), 0)

/** Thickness a leaf's discs and pockets add on top of the sheet. */
export function extrasThickness(p: Project, l: Leaf) {
  const discs = (p.discs ?? []).filter((d) => d.holder.leafId === l.id).length * DISC_THICKNESS_MM
  const pockets = (l.pockets ?? []).reduce(
    (s, k) => s + (p.materials.find((m) => m.id === k.materialId)?.thicknessMm ?? 0.2) + k.contents.reduce((a, c) => a + c.thicknessMm, 0),
    0
  )
  return discs + pockets
}

export const fmt = (n: number, d = 1) => (Math.round(n * 10 ** d) / 10 ** d).toString()

// ---------------------------------------------------------------- discs
export const discById = (p: Project, id: string | null | undefined) => (id ? p.discs?.find((d) => d.id === id) : undefined)
/** The face record for a leaf face or a disc label (discs only have a front). */
export function faceOf(p: Project, id: string, side: FaceSide): Face | undefined {
  const l = p.leaves.find((x) => x.id === id)
  if (l) return l.faces[side]
  if (side !== 'front') return undefined
  return discById(p, id)?.face ?? pocketById(p, id)?.pocket.face
}
export const discLabel = (p: Project, id: string) => `CD${(p.discs ?? []).findIndex((d) => d.id === id) + 1}`
export const discPsdPath = (d: Disc) => {
  const s = slug(d.name)
  return `faces/${s.startsWith('disc') || s.startsWith('cd') ? s : 'disc-' + s}-${d.id.slice(0, 4)}.psd`
}
/** Disc centre on its holder face, in that face's trim coordinates (viewer orientation). */
export function discOnFace(p: Project, d: Disc): { leaf: Leaf; side: FaceSide; x: number; y: number; r: number } | null {
  const leaf = p.leaves.find((l) => l.id === d.holder.leafId)
  if (!leaf) return null
  const W = unfoldedWidth(leaf)
  const y = leaf.heightMm / 2 + d.holder.yMm - leaf.offsetYMm
  const x = d.holder.side === 'front' ? d.holder.xMm : W - d.holder.xMm
  return { leaf, side: d.holder.side, x, y, r: d.diameterMm / 2 }
}

// ---------------------------------------------------------------- outline, tabs, shapes

const ARC = 6
/** Points of a rounded outer corner. */
function corner(out: Pt[], cx: number, cy: number, r: number, a0: number, a1: number) {
  for (let i = 0; i <= ARC; i++) {
    const a = a0 + ((a1 - a0) * i) / ARC
    out.push([cx + r * Math.cos(a), cy + r * Math.sin(a)])
  }
}

/** Tab interval in leaf coords along its edge (fore: y from the leaf top; top / bottom: x from the binding edge). */
export function tabSpan(leaf: Leaf, t: Tab): [number, number] {
  const c = t.edge === 'fore' ? leaf.heightMm / 2 + t.atMm - leaf.offsetYMm : t.atMm
  return [c - t.lengthMm / 2, c + t.lengthMm / 2]
}
export const hasCustomOutline = (leaf: Leaf) => !!leaf.outline?.points?.length || !!leaf.tabs?.length

/**
 * The leaf's cut outline, clockwise (y down), in leaf coords: x from the binding edge (unfolded), y from the top.
 * The SVG outline wins; otherwise the rectangle with its edges cut back around the tabs.
 */
export function leafOutline(leaf: Leaf): Pt[] {
  const W = unfoldedWidth(leaf)
  const H = leaf.heightMm
  if (leaf.outline?.points?.length) return leaf.outline.points
  const tabs = leaf.tabs ?? []
  if (!tabs.length) return [[0, 0], [W, 0], [W, H], [0, H]]
  const on = (e: Tab['edge']) => tabs.filter((t) => t.edge === e).map((t) => ({ t, s: tabSpan(leaf, t) })).sort((a, b) => a.s[0] - b.s[0])
  const D = (e: Tab['edge']) => Math.max(0, ...on(e).map((x) => x.t.depthMm))
  const top = D('top')
  const fore = W - D('fore')
  const bot = H - D('bottom')
  const out: Pt[] = [[0, top]]
  for (const { t, s } of on('top')) {
    const a = Math.max(0.5, s[0])
    const b = Math.min(fore - 0.5, s[1])
    if (b <= a) continue
    const r = Math.min(t.radiusMm ?? 0, (b - a) / 2, t.depthMm)
    const y = top - t.depthMm
    out.push([a, top])
    if (r > 0) (corner(out, a + r, y + r, r, Math.PI, 1.5 * Math.PI), corner(out, b - r, y + r, r, 1.5 * Math.PI, 2 * Math.PI))
    else out.push([a, y], [b, y])
    out.push([b, top])
  }
  out.push([fore, top])
  for (const { t, s } of on('fore')) {
    const a = Math.max(top + 0.5, s[0])
    const b = Math.min(bot - 0.5, s[1])
    if (b <= a) continue
    const r = Math.min(t.radiusMm ?? 0, (b - a) / 2, t.depthMm)
    const x = fore + t.depthMm
    out.push([fore, a])
    if (r > 0) (corner(out, x - r, a + r, r, -0.5 * Math.PI, 0), corner(out, x - r, b - r, r, 0, 0.5 * Math.PI))
    else out.push([x, a], [x, b])
    out.push([fore, b])
  }
  out.push([fore, bot])
  for (const { t, s } of on('bottom').reverse()) {
    const a = Math.max(0.5, s[0])
    const b = Math.min(fore - 0.5, s[1])
    if (b <= a) continue
    const r = Math.min(t.radiusMm ?? 0, (b - a) / 2, t.depthMm)
    const y = bot + t.depthMm
    out.push([b, bot])
    if (r > 0) (corner(out, b - r, y - r, r, 0, 0.5 * Math.PI), corner(out, a + r, y - r, r, 0.5 * Math.PI, Math.PI))
    else out.push([b, y], [a, y])
    out.push([a, bot])
  }
  out.push([0, bot])
  return out
}

/** Even-odd point in polygon. */
export function inPoly(poly: Pt[], x: number, y: number) {
  let inside = false
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const [xi, yi] = poly[i]
    const [xj, yj] = poly[j]
    if (yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) inside = !inside
  }
  return inside
}
function segDist(px: number, py: number, a: Pt, b: Pt) {
  const dx = b[0] - a[0]
  const dy = b[1] - a[1]
  const l = dx * dx + dy * dy
  const t = l ? Math.max(0, Math.min(1, ((px - a[0]) * dx + (py - a[1]) * dy) / l)) : 0
  return Math.hypot(px - a[0] - t * dx, py - a[1] - t * dy)
}
export function polyEdgeDist(poly: Pt[], x: number, y: number) {
  let d = Infinity
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) d = Math.min(d, segDist(x, y, poly[j], poly[i]))
  return d
}
/** A circle lies fully on the leaf (inside its outline). */
export function circleInLeaf(leaf: Leaf, x: number, y: number, r: number) {
  if (!hasCustomOutline(leaf)) return true // rectangle: the callers' own checks cover it
  const o = leafOutline(leaf)
  return inPoly(o, x, y) && polyEdgeDist(o, x, y) >= r
}
/** Every point of a polygon lies on the leaf. */
export function polyInLeaf(leaf: Leaf, pts: Pt[]) {
  const W = unfoldedWidth(leaf)
  const o = leafOutline(leaf)
  return pts.every(([x, y]) => x >= -0.01 && x <= W + 0.01 && y >= -0.01 && y <= leaf.heightMm + 0.01 && (!hasCustomOutline(leaf) || inPoly(o, x, y) || polyEdgeDist(o, x, y) < 0.05))
}

/** Clip a polygon to the vertical strip x0 ≤ x ≤ x1 (Sutherland–Hodgman). */
export function clipStrip(poly: Pt[], x0: number, x1: number): Pt[] {
  const clip = (pts: Pt[], keep: (p: Pt) => boolean, cut: (a: Pt, b: Pt) => Pt) => {
    const out: Pt[] = []
    for (let i = 0; i < pts.length; i++) {
      const a = pts[(i + pts.length - 1) % pts.length]
      const b = pts[i]
      if (keep(b)) {
        if (!keep(a)) out.push(cut(a, b))
        out.push(b)
      } else if (keep(a)) out.push(cut(a, b))
    }
    return out
  }
  const at = (X: number) => (a: Pt, b: Pt): Pt => [X, a[1] + ((b[1] - a[1]) * (X - a[0])) / (b[0] - a[0] || 1e-9)]
  return clip(clip(poly, (p) => p[0] >= x0 - 1e-6, at(x0)), (p) => p[0] <= x1 + 1e-6, at(x1))
}

/** A shape cut's contours in leaf coords. */
export function shapeContours(leaf: Leaf, s: import('@shared/types').ShapeCut): Pt[][] {
  const cx = s.xMm
  const cy = leaf.heightMm / 2 + s.yMm - leaf.offsetYMm
  const a = ((s.rotationDeg || 0) * Math.PI) / 180
  const c = Math.cos(a)
  const n = Math.sin(a)
  const k = s.scale || 1
  return s.contours.map((ct) => ct.map(([x, y]): Pt => [cx + (x * c - y * n) * k, cy + (x * n + y * c) * k]))
}

export interface ShapeInfo {
  id: string
  label?: string
  contours: Pt[][]
  /** Panel the centre falls on. */
  panel: number
  outside: boolean
  crossesFold: boolean
  /** Contours inside other contours: they would fall out, so they are not cut. */
  islands: number
}
export function leafShapes(leaf: Leaf): ShapeInfo[] {
  const widths = panelWidths(leaf)
  return (leaf.shapes ?? []).map((s) => {
    const all0 = shapeContours(leaf, s)
    // a contour inside another one would be an island in the hole: it falls out, so only the outer ones cut
    const contours = all0.filter((c, i) => !all0.some((o, j) => j !== i && o.length > 2 && inPoly(o, c[0][0], c[0][1])))
    const islands = all0.length - contours.length
    let panel = 0
    let x0 = 0
    while (panel < widths.length - 1 && s.xMm > x0 + widths[panel]) x0 += widths[panel++]
    const all = contours.flat()
    const crossesFold = all.some(([x]) => x < x0 - 0.01 || x > x0 + widths[panel] + 0.01)
    return { id: s.id, label: s.label, contours, panel, outside: !polyInLeaf(leaf, all), crossesFold, islands }
  })
}

/** Mirror leaf-coord points into a face's viewer coords. */
export const facePts = (leaf: Leaf, side: FaceSide, pts: Pt[]): Pt[] => (side === 'front' ? pts : pts.map(([x, y]): Pt => [unfoldedWidth(leaf) - x, y]))
export const ptsPath = (pts: Pt[]) => (pts.length ? 'M' + pts.map(([x, y]) => `${x.toFixed(2)} ${y.toFixed(2)}`).join('L') + 'Z' : '')

// ---------------------------------------------------------------- pockets

export const pocketById = (p: Project, id: string | null | undefined) => {
  if (!id) return undefined
  for (const l of p.leaves) {
    const k = l.pockets?.find((x) => x.id === id)
    if (k) return { leaf: l, pocket: k }
  }
  return undefined
}
export const allPockets = (p: Project) => p.leaves.flatMap((leaf) => (leaf.pockets ?? []).map((pocket) => ({ leaf, pocket })))
export const pocketLabel = (p: Project, id: string) => `PK${allPockets(p).findIndex((x) => x.pocket.id === id) + 1}`
export const pocketPsdPath = (leaf: Leaf, k: Pocket) => `faces/${slug(leaf.name)}-pocket-${k.id.slice(0, 4)}.psd`

/** Pocket rectangle in leaf coords (x from the binding edge, y from the leaf top). */
export function pocketRect(leaf: Leaf, k: Pocket) {
  const x = k.xMm - k.widthMm / 2
  const y = leaf.heightMm / 2 + k.yMm - leaf.offsetYMm - k.heightMm / 2
  return { x, y, w: k.widthMm, h: k.heightMm }
}
/** The space inside: the rectangle minus the glue strips on the three closed edges. */
export function pocketInner(leaf: Leaf, k: Pocket) {
  const r = pocketRect(leaf, k)
  const g = k.glueMm
  const l = k.open === 'binding' ? 0 : g
  const rt = k.open === 'fore' ? 0 : g
  const t = k.open === 'top' ? 0 : g
  const b = k.open === 'bottom' ? 0 : g
  return { x: r.x + l, y: r.y + t, w: r.w - l - rt, h: r.h - t - b }
}
/** Which way contents come out, in leaf coords (x toward the fore edge, y down). */
export const pocketOutDir = (k: Pocket): [number, number] =>
  k.open === 'fore' ? [1, 0] : k.open === 'binding' ? [-1, 0] : k.open === 'top' ? [0, -1] : [0, 1]

/** The pocket on a disc's holder face whose rectangle holds the disc centre. */
export function pocketOfDisc(p: Project, d: Disc) {
  const leaf = p.leaves.find((l) => l.id === d.holder.leafId)
  if (!leaf) return undefined
  const y = leaf.heightMm / 2 + d.holder.yMm - leaf.offsetYMm
  return (leaf.pockets ?? []).find((k) => {
    if (k.side !== d.holder.side) return false
    const r = pocketRect(leaf, k)
    return d.holder.xMm >= r.x && d.holder.xMm <= r.x + r.w && y >= r.y && y <= r.y + r.h
  })
}
export const discsInPocket = (p: Project, k: Pocket) => (p.discs ?? []).filter((d) => pocketOfDisc(p, d)?.id === k.id)
