import type { FaceSide, Leaf, Project } from '@shared/types'
import { faceKey, unfoldedWidth } from './geometry'

export interface Placed {
  leafId: string
  side: FaceSide
  /** trim top-left, mm, world space */
  x: number
  y: number
  w: number
  h: number
}

export interface Spine {
  x: number
  cy: number
  top: number
  bottom: number
}

export interface Layout {
  boards: Placed[]
  spines: Spine[]
  bounds: { x: number; y: number; w: number; h: number }
}

const ROW_GAP = 34
const COL_GAP = 40
export const SPINE_GAP = 8

interface Item {
  /** width left of the anchor and right of it (spreads: anchor = spine) */
  l: number
  r: number
  place: (anchorX: number, rowTop: number) => void
}

/** Flow items into rows; picks the row width that gives the largest zoom for the viewport aspect. */
export type Arrange = 'grid' | 'row' | 'column'

function flow(items: Item[], rowH: number, aspect: number, arrange: Arrange) {
  const widths = items.map((it) => it.l + it.r)
  const total = widths.reduce((a, b) => a + b + COL_GAP, 0)
  const pack = (limit: number) => {
    const rows: number[][] = [[]]
    let w = 0
    items.forEach((_, i) => {
      const add = widths[i] + (rows[rows.length - 1].length ? COL_GAP : 0)
      if (w + add > limit && rows[rows.length - 1].length) {
        rows.push([])
        w = 0
      }
      w += widths[i] + (rows[rows.length - 1].length ? COL_GAP : 0)
      rows[rows.length - 1].push(i)
    })
    const maxW = Math.max(...rows.map((r) => r.reduce((a, i, k) => a + widths[i] + (k ? COL_GAP : 0), 0)))
    return { rows, maxW }
  }
  let best = pack(arrange === 'column' ? 0 : total + 1)
  let bestZ = 0
  for (let c = 1; arrange === 'grid' && c <= items.length; c++) {
    const res = pack(total / c + 1)
    const z = Math.min(aspect / res.maxW, 1 / (res.rows.length * rowH))
    if (z > bestZ) {
      bestZ = z
      best = res
    }
  }
  best.rows.forEach((row, r) => {
    let x = 0
    for (const i of row) {
      items[i].place(x + items[i].l, r * rowH)
      x += widths[i] + COL_GAP
    }
  })
}

/**
 * Artboard placement, flowed into rows shaped to the viewport aspect.
 * spreads: reading order (back of leaf n | front of leaf n+1) around a spine.
 * leaves: front | back per leaf.
 */
export function layout2d(p: Project, mode: 'leaves' | 'spreads' | 'free', aspect = 1.6, arrange: Arrange = 'grid'): Layout {
  if (mode === 'free') return freeLayout(p)
  const boards: Placed[] = []
  const spines: Spine[] = []
  const n = p.leaves.length
  const ext = p.leaves.map((l) => [l.offsetYMm - l.heightMm / 2, l.offsetYMm + l.heightMm / 2])
  const lo = Math.min(0, ...ext.map((e) => e[0]))
  const hi = Math.max(0, ...ext.map((e) => e[1]))
  const rowH = hi - lo + ROW_GAP

  if (mode === 'leaves') {
    flow(
      p.leaves.map((l) => {
        const w = unfoldedWidth(l)
        return {
          l: 0,
          r: w * 2 + 16,
          place: (x: number, top: number) => {
            const y = top - lo + l.offsetYMm - l.heightMm / 2
            boards.push({ leafId: l.id, side: 'front', x, y, w, h: l.heightMm })
            boards.push({ leafId: l.id, side: 'back', x: x + w + 16, y, w, h: l.heightMm })
          }
        }
      }),
      rowH,
      aspect,
      arrange
    )
  } else {
    const spreads: [Leaf | null, Leaf | null][] = []
    for (let s = 0; s <= n; s++) spreads.push([s > 0 ? p.leaves[s - 1] : null, s < n ? p.leaves[s] : null])
    flow(
      spreads.map(([left, right]) => ({
        l: (left ? unfoldedWidth(left) : 0) + SPINE_GAP / 2,
        r: (right ? unfoldedWidth(right) : 0) + SPINE_GAP / 2,
        place: (sx: number, top: number) => {
          const cy = top - lo
          let t = 0
          let b = 0
          if (left) {
            const w = unfoldedWidth(left)
            boards.push({ leafId: left.id, side: 'back', x: sx - SPINE_GAP / 2 - w, y: cy + left.offsetYMm - left.heightMm / 2, w, h: left.heightMm })
          }
          if (right) {
            const w = unfoldedWidth(right)
            boards.push({ leafId: right.id, side: 'front', x: sx + SPINE_GAP / 2, y: cy + right.offsetYMm - right.heightMm / 2, w, h: right.heightMm })
          }
          for (const l of [left, right]) if (l) {
            t = Math.min(t, l.offsetYMm - l.heightMm / 2)
            b = Math.max(b, l.offsetYMm + l.heightMm / 2)
          }
          spines.push({ x: sx, cy, top: cy + t, bottom: cy + b })
        }
      })),
      rowH,
      aspect,
      arrange
    )
  }

  return { boards, spines, bounds: boundsOf(boards) }
}

export function boundsOf(boards: Placed[]) {
  let x0 = Infinity
  let y0 = Infinity
  let x1 = -Infinity
  let y1 = -Infinity
  for (const b of boards) {
    x0 = Math.min(x0, b.x)
    y0 = Math.min(y0, b.y)
    x1 = Math.max(x1, b.x + b.w)
    y1 = Math.max(y1, b.y + b.h)
  }
  if (!boards.length) [x0, y0, x1, y1] = [0, 0, 100, 100]
  return { x: x0, y: y0, w: x1 - x0, h: y1 - y0 }
}

export type Anchor = { x: number; y: number }

/** Anchor of a placed face: binding edge x, ring-axis centre y. Size changes never move it. */
export function anchorOf(b: Placed, leaf: Leaf): Anchor {
  return { x: b.side === 'front' ? b.x : b.x + b.w, y: b.y - leaf.offsetYMm + leaf.heightMm / 2 }
}

/** Place a face from its anchor. */
export function placeAt(a: Anchor, leaf: Leaf, side: FaceSide): Placed {
  const w = unfoldedWidth(leaf)
  return { leafId: leaf.id, side, x: side === 'front' ? a.x : a.x - w, y: a.y + leaf.offsetYMm - leaf.heightMm / 2, w, h: leaf.heightMm }
}

/** Anchors for every face of a layout. */
export function anchorsOf(lay: Layout, p: Project): Record<string, Anchor> {
  const byId = new Map(p.leaves.map((l) => [l.id, l]))
  const out: Record<string, Anchor> = {}
  for (const b of lay.boards) {
    const l = byId.get(b.leafId)
    if (l) out[faceKey(b.leafId, b.side)] = anchorOf(b, l)
  }
  return out
}

/** Re-place the boards of a frozen layout using current leaf sizes (keeps the binding edge and ring axis fixed while dragging). */
export function reflowFrozen(frozen: Layout, frozenProject: Project, p: Project): Layout {
  const old = new Map(frozenProject.leaves.map((l) => [l.id, l]))
  const now = new Map(p.leaves.map((l) => [l.id, l]))
  const boards = frozen.boards.flatMap((b) => {
    const o = old.get(b.leafId)
    const n = now.get(b.leafId)
    if (!o || !n) return []
    return [placeAt(anchorOf(b, o), n, b.side)]
  })
  return { boards, spines: frozen.spines, bounds: boundsOf(boards) }
}

function freeLayout(p: Project): Layout {
  const pos = p.board?.positions ?? {}
  const boards: Placed[] = []
  const missing: [Leaf, FaceSide][] = []
  for (const l of p.leaves)
    for (const side of ['front', 'back'] as FaceSide[]) {
      const a = pos[faceKey(l.id, side)]
      if (a) boards.push(placeAt(a, l, side))
      else missing.push([l, side])
    }
  if (missing.length) {
    // faces added since the layout was seeded: lay them out in a row under everything else
    const b = boards.length ? boundsOf(boards) : { x: 0, y: -ROW_GAP, w: 0, h: 0 }
    let x = b.x
    const top = b.y + b.h + ROW_GAP + 12
    for (const [l, side] of missing) {
      const w = unfoldedWidth(l)
      const a = { x: side === 'front' ? x : x + w, y: top + l.heightMm / 2 - l.offsetYMm }
      boards.push(placeAt(a, l, side))
      x += w + COL_GAP / 2
    }
  }
  return { boards, spines: [], bounds: boundsOf(boards) }
}
